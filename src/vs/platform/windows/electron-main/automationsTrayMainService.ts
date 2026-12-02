/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as electron from 'electron';
import { join } from '../../../base/common/path.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { isWindows } from '../../../base/common/platform.js';
import { localize } from '../../../nls.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../configuration/common/configurationRegistry.js';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILifecycleMainService } from '../../lifecycle/electron-main/lifecycleMainService.js';
import { ILogService } from '../../log/common/log.js';
import { Registry } from '../../registry/common/platform.js';
import { ICodeWindow } from '../../window/electron-main/window.js';
import { IWindowsMainService } from './windows.js';

/** Mirrors workbench `chat.automations.keepRunningInBackground` (layer-safe for electron-main). */
export const CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING = 'chat.automations.keepRunningInBackground';

export const IAutomationsTrayMainService = createDecorator<IAutomationsTrayMainService>('automationsTrayMainService');

export interface IAutomationsTrayMainService {
	readonly _serviceBrand: undefined;
}

// Register in the main process so ConfigurationService sees the default without
// waiting for the browser contribution (otherwise getValue() is always undefined).
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'chat',
	properties: {
		[CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			// allow-any-unicode-next-line
			description: localize('chat.automations.keepRunningInBackground', "Оставлять автоматизации после закрытия окна. В Windows Arni остаётся у часов и продолжает задачи по расписанию. Полный выход — через «Выйти» в меню этого значка."),
		},
	},
});

/**
 * On Windows, when automations keep-alive is enabled, closing the last window
 * hides it to the tray instead of quitting so Agent Host / schedulers stay alive.
 *
 * Important: hide must happen *before* lifecycle unload. Unloading the renderer and
 * then only hiding the BrowserWindow leaves a dead UI after restore from tray.
 */
export class AutomationsTrayMainService extends Disposable implements IAutomationsTrayMainService {
	declare readonly _serviceBrand: undefined;
	private tray: electron.Tray | undefined;
	private balloonShown = false;
	private forceQuit = false;
	private hiddenToTray = false;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@ILifecycleMainService private readonly lifecycleMainService: ILifecycleMainService,
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		if (!isWindows) {
			return;
		}

		this.lifecycleMainService.setWindowCloseInterceptor(window => this.tryHideToTray(window));
		this._register({ dispose: () => this.lifecycleMainService.setWindowCloseInterceptor(undefined) });

		// Safety net: if Electron still tries to quit while we are tray-only, cancel it.
		const onWindowAllClosed = () => {
			if (this.forceQuit || this.lifecycleMainService.quitRequested) {
				return;
			}
			if (this.hiddenToTray && this.isKeepAliveEnabled()) {
				this.logService.info('[AutomationsTray] Prevented window-all-closed quit while hidden to tray.');
			}
		};
		electron.app.on('window-all-closed', onWindowAllClosed);
		this._register({ dispose: () => electron.app.removeListener('window-all-closed', onWindowAllClosed) });
	}

	private tryHideToTray(window: ICodeWindow): boolean {
		if (this.forceQuit || this.lifecycleMainService.quitRequested) {
			return false;
		}
		if (!this.isKeepAliveEnabled()) {
			this.logService.info('[AutomationsTray] keepRunningInBackground is off; allowing quit.');
			return false;
		}

		// Only redirect when this is the last visible code window.
		const visibleCount = this.windowsMainService.getWindows().filter(w => {
			const bw = w.win;
			return !!bw && !bw.isDestroyed() && bw.isVisible();
		}).length;
		if (visibleCount > 1) {
			return false;
		}

		const win = window.win;
		if (!win || win.isDestroyed()) {
			return false;
		}

		try {
			win.hide();
			this.hiddenToTray = true;
			this.ensureTray(win);
			this.logService.info('[AutomationsTray] Hid last window to tray for background automations.');
			return true;
		} catch (error) {
			this.logService.warn('[AutomationsTray] Failed to hide window to tray.', error);
			return false;
		}
	}

	private isKeepAliveEnabled(): boolean {
		const value = this.configurationService.getValue<boolean | undefined>(CHAT_AUTOMATIONS_KEEP_RUNNING_IN_BACKGROUND_SETTING);
		// Default is true; treat missing/undefined as enabled so main works even if
		// defaults were not merged yet.
		return value !== false;
	}

	private ensureTray(win: electron.BrowserWindow): void {
		if (this.tray) {
			return;
		}
		const icon = this.resolveTrayIcon();
		this.tray = new electron.Tray(icon);
		this.tray.setToolTip('Arni');
		// Plain strings: main-process NLS indices can resolve to unrelated
		// messages when the language pack/bundle are out of sync.
		const contextMenu = electron.Menu.buildFromTemplate([
			{
				// allow-any-unicode-next-line
				label: 'Открыть',
				click: () => this.reveal(win),
			},
			{
				// allow-any-unicode-next-line
				label: 'Выйти',
				click: () => this.quitFully(win),
			},
		]);
		this.tray.setContextMenu(contextMenu);
		this.tray.on('click', () => this.reveal(win));
		this.tray.on('double-click', () => this.reveal(win));
		if (!this.balloonShown) {
			this.balloonShown = true;
			try {
				this.tray.displayBalloon({
					title: 'Arni',
					// allow-any-unicode-next-line
					content: 'Arni продолжает выполнять автоматизации. Откройте его из значка рядом с часами.',
				});
			} catch {
				// Balloon is best-effort on some Windows configurations.
			}
		}
	}

	private resolveTrayIcon(): electron.NativeImage {
		const candidates = [
			join(this.environmentMainService.appRoot, 'resources/win32/code.ico'),
			join(this.environmentMainService.appRoot, 'resources/win32/code_150x150.png'),
			join(this.environmentMainService.appRoot, 'resources/win32/code_128.png'),
			electron.app.getAppPath() ? join(electron.app.getAppPath(), 'resources/win32/code.ico') : '',
		].filter(Boolean);
		for (const iconPath of candidates) {
			try {
				const image = electron.nativeImage.createFromPath(iconPath);
				if (!image.isEmpty()) {
					return image;
				}
			} catch {
				// try next candidate
			}
		}
		try {
			const exePath = electron.app.getPath('exe');
			const fromExe = electron.nativeImage.createFromPath(exePath);
			if (!fromExe.isEmpty()) {
				return fromExe;
			}
		} catch {
			// ignore
		}
		// 16x16 blue PNG so Tray never receives an empty image on Windows.
		const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAKUlEQVQ4T2NkYGD4z0ABYBzVMKoBFGAYNQAEGBiYGIgXYGQwGsGgGgAACqYBAZ5k5vQAAAAASUVORK5CYII=', 'base64');
		const fallback = electron.nativeImage.createFromBuffer(png);
		this.logService.trace('[AutomationsTray] Using fallback tray icon.');
		return fallback;
	}

	private reveal(win: electron.BrowserWindow): void {
		if (win.isDestroyed()) {
			return;
		}
		this.hiddenToTray = false;
		if (win.isMinimized()) {
			win.restore();
		}
		win.show();
		win.focus();
	}

	private quitFully(win: electron.BrowserWindow): void {
		this.forceQuit = true;
		this.hiddenToTray = false;
		this.lifecycleMainService.setWindowCloseInterceptor(undefined);
		this.tray?.destroy();
		this.tray = undefined;
		void this.lifecycleMainService.quit();
		if (!win.isDestroyed()) {
			win.show();
			win.close();
		}
	}
}
