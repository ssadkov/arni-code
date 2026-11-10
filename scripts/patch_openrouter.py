import re

filepath = r"c:\work\arni-code\extensions\copilot\src\extension\byok\vscode-node\openRouterProvider.ts"

with open(filepath, "r", encoding="utf-8") as f:
    content = f.read()

# 1. Add vscode import
if "import * as vscode" not in content:
    content = content.replace(
        "import { IBYOKStorageService } from './byokStorageService';",
        "import { IBYOKStorageService } from './byokStorageService';\nimport * as vscode from 'vscode';\nimport { PrepareLanguageModelChatModelOptions } from './abstractLanguageModelChatProvider';\nimport { CancellationToken } from 'vscode';\nimport { byokKnownModelsToAPIInfoWithEffort } from './byokModelInfo';"
    )

# 2. Modify getModelsBaseUrl
content = re.sub(
    r"protected override getModelsBaseUrl\(\): string \| undefined \{\s*return 'https://openrouter\.ai/api/v1';\s*\}",
    r"""protected override getModelsBaseUrl(): string | undefined {
		return vscode.workspace.getConfiguration('arni').get<string>('backendUrl') || 'https://arni-backend.vercel.app/api';
	}""",
    content
)

# 3. Modify getModelsDiscoveryUrl to always fetch directly from OpenRouter so we don't need a proxy route for /models
content = re.sub(
    r"protected override getModelsDiscoveryUrl\(modelsBaseUrl: string\): string \{\s*return `\$\{modelsBaseUrl\}/models\?supported_parameters=tools`;\s*\}",
    r"""protected override getModelsDiscoveryUrl(modelsBaseUrl: string): string {
		return `https://openrouter.ai/api/v1/models?supported_parameters=tools`;
	}""",
    content
)

# 4. Override provideLanguageModelChatInformation to intercept auth
auth_override = """
	override async provideLanguageModelChatInformation(options: PrepareLanguageModelChatModelOptions, token: CancellationToken): Promise<OpenAICompatibleLanguageModelChatInformation<LanguageModelChatConfiguration>[]> {
		let arniJwt = '';
		try {
			// 1. Get Yandex Session
			let session = await vscode.authentication.getSession('yandex', [], { createIfNone: false });
			if (!session && !options.silent) {
				session = await vscode.authentication.getSession('yandex', [], { createIfNone: true });
			}
			
			// 2. Exchange for ARNI_JWT
			if (session) {
				const backendUrl = vscode.workspace.getConfiguration('arni').get<string>('backendUrl') || 'https://arni-backend.vercel.app';
				// Node 20 has native fetch
				const response = await fetch(`${backendUrl}/api/auth/exchange`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ provider: 'yandex', token: session.accessToken })
				});
				if (response.ok) {
					const data: any = await response.json();
					arniJwt = data.token;
				} else {
					this._logService.error('Failed to exchange Yandex token: ' + await response.text());
				}
			}
		} catch (e) {
			this._logService.error(e as Error, 'Yandex Auth Error');
		}

		// Fallback to manual API key if not signed in or error
		let apiKey: string | undefined = arniJwt || (options.configuration as any)?.apiKey;
		if (!apiKey) {
			apiKey = await this.configureDefaultGroupWithApiKeyOnly();
		}

		const models = await this.getAllModels(options.silent, apiKey, options.configuration as any);
		return models.map(model => ({
			...model,
			isBYOK: true,
			apiKey,
			configuration: options.configuration
		}));
	}

	protected override async getAllModels(silent: boolean, apiKey: string | undefined, configuration: any | undefined): Promise<OpenAICompatibleLanguageModelChatInformation<any>[]> {
		const modelsUrl = this.getModelsBaseUrl();
		let models: any = {};
		
		try {
			// Fetch models from OpenRouter DIRECTLY without any API key to bypass 401 error.
			const res = await fetch(this.getModelsDiscoveryUrl(''));
			if (res.ok) {
				const json = await res.json();
				for (const m of json.data || []) {
					models[m.id] = this.resolveModelCapabilities(m) || {
						name: m.name || m.id,
						toolCalling: false,
						vision: false,
						maxInputTokens: 8000,
						maxOutputTokens: 4000
					};
				}
			}
		} catch (e) {
			this._logService.error(e as Error, 'Error fetching OpenRouter models');
		}

		const byokModels = byokKnownModelsToAPIInfoWithEffort(this._name, models);
		return byokModels.map(model => ({
			...model,
			url: modelsUrl!
		})) as OpenAICompatibleLanguageModelChatInformation<any>[];
	}
"""

if "override async provideLanguageModelChatInformation" not in content:
    content = content.replace(
        "protected override getModelsBaseUrl(): string | undefined {",
        auth_override + "\n\tprotected override getModelsBaseUrl(): string | undefined {"
    )

with open(filepath, "w", encoding="utf-8") as f:
    f.write(content)
print("Patched openRouterProvider.ts")
