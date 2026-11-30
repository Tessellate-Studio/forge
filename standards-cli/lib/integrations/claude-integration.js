const fs = require('fs-extra');
const path = require('path');
const { execFileSync } = require('child_process');
const { commentIssue } = require('../../../tools/github-rest/lib/rest');

class ClaudeIntegration {
  constructor(config = {}) {
    this.config = {
      autoReview: true,
      reviewComments: true,
      ...config.claude,
    };
    // execFileSync(cmd, args, opts): no shell, ever. Injected in tests.
    this.run = config.run || execFileSync;
  }

  /** owner/name of the checkout's origin remote. */
  repoSlug(cwd) {
    const url = String(
      this.run('git', ['-C', cwd, 'remote', 'get-url', 'origin'], {
        encoding: 'utf8',
      })
    ).trim();
    // The last two path segments: github.com, an SSH host alias
    // (git@github-work:o/r.git) and a local git proxy (…/git/o/r) all end so.
    const m = url.match(/[:/]([^/:]+\/[^/:]+?)(?:\.git)?\/?$/);
    if (!m) {
      throw new Error(`origin is not a GitHub repo: ${url}`);
    }
    return m[1];
  }

  /**
   * Comment on a PR by REST, the body as JSON on stdin (forge#218). It was
   * `execSync(`gh pr comment N --body "${text}"`)`: GraphQL, which a cloud
   * session refuses, and a shell string, so a suggestion holding `"` or
   * `$(…)` ran as a command (OWASP A03).
   */
  postComment(prNumber, body, cwd) {
    const gh = (args, input) =>
      this.run('gh', args, { cwd, encoding: 'utf8', input });
    return commentIssue(gh, this.repoSlug(cwd), prNumber, body);
  }

  // Setup Claude integration for GitHub repository
  async setupIntegration(projectPath) {
    try {
      // Create .claude.json configuration
      const claudeConfig = {
        name: path.basename(projectPath),
        description: 'Best Practices SDK managed project',
        auto_review: this.config.autoReview,
        review_triggers: ['pull_request', 'push'],
        standards: {
          enforce_comments: true,
          max_function_lines: 50,
          security_scan: true,
          performance_check: true,
        },
      };

      const configPath = path.join(projectPath, '.claude.json');
      await fs.writeJson(configPath, claudeConfig, { spaces: 2 });

      console.log('✅ Claude configuration created');
      return {
        success: true,
        message: 'Claude integration configured successfully',
        configPath,
      };
    } catch (error) {
      return {
        success: false,
        message: `Failed to setup Claude integration: ${error.message}`,
        error,
      };
    }
  }

  // Request Claude code review via GitHub API
  async requestReview(prNumber, repositoryPath) {
    try {
      const cwd = repositoryPath || process.cwd();

      // Use GitHub CLI to request Claude review
      const reviewMessage = `@claude-code Please review this PR for:

🔍 **Code Quality Checks:**
- In-line comments for all functions
- Function length (max 50 lines)
- Error handling patterns
- Code readability and maintainability

🔒 **Security Review:**
- No hardcoded secrets or API keys
- Secure dependency usage
- Input validation and sanitization

⚡ **Performance Analysis:**
- Bundle size impact
- Potential performance bottlenecks
- Efficient algorithms and patterns

📋 **Best Practices Compliance:**
- Follows established coding standards
- Proper testing coverage
- Documentation quality

Please provide feedback and approve if all standards are met.`;

      // Comment on the PR with review request
      this.postComment(prNumber, reviewMessage, cwd);

      console.log(`✅ Claude review requested for PR #${prNumber}`);

      return {
        success: true,
        message: `Review requested for PR #${prNumber}`,
        prNumber,
      };
    } catch (error) {
      return {
        success: false,
        message: `Failed to request Claude review: ${error.message}`,
        error,
      };
    }
  }

  // Generate automated code suggestions
  async generateSuggestions(filePath, issues) {
    const suggestions = [];

    for (const issue of issues) {
      switch (issue.type) {
        case 'missing-comment':
          suggestions.push({
            line: issue.line,
            suggestion: `// Add descriptive comment for ${
              issue.functionName || 'this function'
            }`,
            type: 'add-comment',
            priority: 'medium',
          });
          break;

        case 'long-function':
          suggestions.push({
            line: issue.line,
            suggestion:
              'Consider breaking this function into smaller, more focused functions',
            type: 'refactor-function',
            priority: 'high',
          });
          break;

        case 'hardcoded-secret':
          suggestions.push({
            line: issue.line,
            suggestion:
              'Move this sensitive data to environment variables or secure configuration',
            type: 'security-fix',
            priority: 'critical',
          });
          break;

        case 'performance-issue':
          suggestions.push({
            line: issue.line,
            suggestion: this._getPerformanceSuggestion(issue),
            type: 'performance-optimization',
            priority: 'medium',
          });
          break;

        default:
          suggestions.push({
            line: issue.line,
            suggestion: `Address ${issue.type}: ${issue.message}`,
            type: 'general',
            priority: 'low',
          });
      }
    }

    return suggestions;
  }

  // Create automated PR comment with suggestions
  async createReviewComment(prNumber, suggestions, repositoryPath) {
    try {
      if (suggestions.length === 0) {
        const approvalComment = `## 🤖 Claude Code Review - ✅ APPROVED

**Code Quality:** Excellent ✅  
**Security:** No issues found ✅  
**Performance:** Optimized ✅  
**Best Practices:** Compliant ✅

This code meets all Best Practices SDK standards. Ready for merge! 🚀`;

        this.postComment(
          prNumber,
          approvalComment,
          repositoryPath || process.cwd()
        );

        return { success: true, approved: true };
      }

      // Group suggestions by priority
      const critical = suggestions.filter(s => s.priority === 'critical');
      const high = suggestions.filter(s => s.priority === 'high');
      const medium = suggestions.filter(s => s.priority === 'medium');
      const low = suggestions.filter(s => s.priority === 'low');

      let comment = `## 🤖 Claude Code Review - Suggestions\n\n`;

      if (critical.length > 0) {
        comment += `### 🚨 Critical Issues (Must Fix)\n`;
        for (const issue of critical) {
          comment += `- **Line ${issue.line}:** ${issue.suggestion}\n`;
        }
        comment += `\n`;
      }

      if (high.length > 0) {
        comment += `### ⚠️ High Priority Issues\n`;
        for (const issue of high) {
          comment += `- **Line ${issue.line}:** ${issue.suggestion}\n`;
        }
        comment += `\n`;
      }

      if (medium.length > 0) {
        comment += `### 💡 Medium Priority Suggestions\n`;
        for (const issue of medium) {
          comment += `- **Line ${issue.line}:** ${issue.suggestion}\n`;
        }
        comment += `\n`;
      }

      if (low.length > 0) {
        comment += `### 📝 Low Priority Improvements\n`;
        for (const issue of low) {
          comment += `- **Line ${issue.line}:** ${issue.suggestion}\n`;
        }
        comment += `\n`;
      }

      comment += `---\n*Automated review by Best Practices SDK Claude Integration*`;

      this.postComment(prNumber, comment, repositoryPath || process.cwd());

      return {
        success: true,
        approved: critical.length === 0 && high.length === 0,
        suggestions: suggestions.length,
      };
    } catch (error) {
      return {
        success: false,
        message: `Failed to create review comment: ${error.message}`,
        error,
      };
    }
  }

  // Generate performance-specific suggestions
  _getPerformanceSuggestion(issue) {
    const suggestions = {
      'console-log':
        'Remove console.log statements before production deployment',
      'dom-query': 'Cache DOM queries in variables to avoid repeated lookups',
      'nested-loop':
        'Consider using more efficient algorithms or data structures',
      'nested-foreach': 'Use map/reduce or flatten the data structure first',
      'inefficient-clone':
        'Use structured cloning or a dedicated library like lodash',
    };

    return (
      suggestions[issue.subtype] ||
      'Consider optimizing this code pattern for better performance'
    );
  }

  // Check if Claude is available and configured
  async checkIntegration() {
    try {
      // Check if GitHub CLI is available
      this.run('gh', ['--version'], { encoding: 'utf8' });

      // Can gh reach the API? Asked with a real call, not `gh auth status`:
      // a cloud session's placeholder token fails that check while every API
      // call works (forge#202). rate_limit needs no scope and costs no quota.
      this.run('gh', ['api', 'rate_limit'], { encoding: 'utf8' });

      return {
        available: true,
        authenticated: true,
        message: 'Claude integration ready',
      };
    } catch (error) {
      return {
        available: false,
        authenticated: false,
        message: 'GitHub CLI not available or not authenticated',
        error: error.message,
      };
    }
  }
}

module.exports = ClaudeIntegration;
