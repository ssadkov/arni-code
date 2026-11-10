# VS Code Agents Instructions

This file provides instructions for AI coding agents working with the VS Code codebase.

For detailed project overview, architecture, coding guidelines, and validation steps, see the [Copilot Instructions](.github/copilot-instructions.md).

For live specialist/model evaluations, consult the [versioned test journal](docs/testing/README.md). Use Qwen and Kimi through Amazon Bedrock as the default paid test candidates; use AWS model IDs, regional prices, and account availability rather than OpenRouter equivalents. Keep Sonnet available without prioritizing it or automatically falling back to it. Record each run separately with component versions, actual model/provider, cost, evidence hashes, limitations, and comparison to the previous run. Keep private raw evidence in the ignored local archive described in the journal. These are testing preferences, not a request to change product model availability.
