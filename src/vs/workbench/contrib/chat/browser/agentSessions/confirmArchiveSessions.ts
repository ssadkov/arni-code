/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { ChatSessionArchiveActionWording, getChatSessionArchiveActionPresentation } from '../../../../../platform/chat/common/sessionArchiveActions.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';

/**
 * Set once the user opts out of the confirmation. Separate from the opt-out for archiving
 * a whole section or group, so that opting out there does not silence this confirmation.
 */
const SKIP_CONFIRMATION_STORAGE_KEY = 'chat.sessions.skipArchiveSessionConfirmation';

/**
 * Asks the user to confirm archiving the individually selected sessions.
 *
 * @returns whether the sessions should be archived.
 */
export async function confirmArchiveSessions(titles: readonly string[], wording: ChatSessionArchiveActionWording, dialogService: IDialogService, storageService: IStorageService): Promise<boolean> {
	if (storageService.getBoolean(SKIP_CONFIRMATION_STORAGE_KEY, StorageScope.PROFILE, false)) {
		return true;
	}

	const markAsDone = wording === ChatSessionArchiveActionWording.MarkAsDone;
	let message: string;
	if (titles.length === 1) {
		message = markAsDone
			? localize('markSessionDone.confirmSingle', "Mark chat \"{0}\" as done?", titles[0])
			: localize('archiveSession.confirmSingle', "Archive chat \"{0}\"?", titles[0]);
	} else {
		message = markAsDone
			? localize('markSessionsDone.confirm', "Mark selected chats as done ({0})?", titles.length)
			: localize('archiveSessions.confirm', "Archive selected chats ({0})?", titles.length);
	}

	const { confirmed, checkboxChecked } = await dialogService.confirm({
		message,
		detail: markAsDone
			? localize('markSessionsDone.detail', "You can restore chats later from the sessions list.")
			: localize('archiveSessions.detail', "You can unarchive chats later from the sessions list."),
		primaryButton: getChatSessionArchiveActionPresentation(wording).archive.title.value,
		checkbox: {
			label: localize('doNotAskAgain', "Do not ask me again")
		}
	});

	if (confirmed && checkboxChecked) {
		storageService.store(SKIP_CONFIRMATION_STORAGE_KEY, true, StorageScope.PROFILE, StorageTarget.USER);
	}

	return confirmed;
}
