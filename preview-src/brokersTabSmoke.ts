import type { BrokerSnapshot } from '../src/brokers/brokerTypes';
import type { ChatViewState, ViewToHost } from '../src/chat/chatProtocol';

export async function checkBrokersTab(frame: HTMLIFrameElement, state: ChatViewState, received: ViewToHost[]): Promise<void> {
	const doc = frame.contentDocument!;
	const win = frame.contentWindow!;
	const check = (condition: unknown, detail: string) => {
		if (!condition) { throw new Error('Brokers tab: ' + detail); }
	};
	const wait = () => new Promise(resolve => setTimeout(resolve, 125));
	const panel = doc.querySelector<HTMLElement>('#composer-brokers')!;
	const tab = doc.querySelector<HTMLButtonElement>('#composer-tab-brokers')!;
	const snapshot: BrokerSnapshot = {
		chatId: state.chatId,
		connections: [
			{ id: 'database', name: 'Staging database', kind: 'postgres', endpoint: 'readonly@db.test:5432/app' },
			{ id: 'shell', name: 'App server', kind: 'ssh', action: 'Service status', endpoint: 'deploy@app.test:22' },
		],
		granted: [],
		activity: [{ at: Date.now(), connection: 'Staging database', operation: 'postgres_query', outcome: 'succeeded' }],
	};
	const send = (payload: unknown) => win.postMessage(payload, location.origin);
	const show = (value: BrokerSnapshot) => send({ type: 'brokers', chatId: value.chatId, snapshot: value });
	const click = (label: string) => {
		const button = [...panel.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === label || item.getAttribute('aria-label') === label);
		check(button, 'missing ' + label);
		button!.click();
	};
	const start = received.length;
	// Any agent can be given a connection: the broker tools are on the window's MCP server.
	send({ type: 'state', state: { ...state, mcpAgent: 'claude' } });
	await wait();
	tab.click();
	await wait();
	check(!panel.hidden && received.slice(start).some(message => message.type === 'brokers' && message.action === 'load'
		&& message.chatId === state.chatId), 'opening the tab did not load the active chat');
	show(snapshot);
	await wait();
	check(panel.querySelector('.cl-section')?.textContent?.includes('Staging database') && !panel.textContent?.includes('App server'), 'unexpected Postgres connections');
	check(panel.textContent?.includes('readonly@db.test:5432/app'), 'the connection does not say where it points');
	check(panel.textContent?.includes('Recent activity') && panel.textContent.includes('Succeeded'), 'activity outcome missing');
	panel.querySelector<HTMLButtonElement>('.broker-segment[data-kind="ssh"]')!.click();
	await wait();
	check(panel.textContent?.includes('App server') && panel.textContent.includes('Service status'), 'SSH connection or action missing');
	check([...panel.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Share')?.disabled === false,
		'Share is disabled for a Claude Code chat');
	click('Share');
	await wait();
	check(received.some(message => message.type === 'brokers' && message.action === 'grant'
		&& message.chatId === state.chatId && message.id === 'shell'), 'grant did not name the active chat and connection');
	show({ ...snapshot, granted: [{ id: 'shell', expires: Date.now() + 60_000 }] });
	await wait();
	check(panel.textContent?.includes('Shared until'), 'share was not confirmed');
	check(doc.querySelector('.chip-broker')?.textContent?.includes('App server'), 'shared connection is missing from the composer');
	check(doc.querySelector('.chip-broker .chip-open')?.getAttribute('aria-label')?.includes('App server'),
		'the chip\'s accessible name does not name its connection');
	// Stop sharing from the keyboard: the snapshot that follows rebuilds the list, and focus must come back.
	const stop = [...panel.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === 'Stop sharing')!;
	stop.focus();
	show({ ...snapshot, granted: [{ id: 'shell', expires: Date.now() + 60_000 }] });
	await wait();
	check(doc.activeElement?.textContent === 'Stop sharing', 'a rebuild took the focus from Stop sharing');
	click('Stop sharing');
	await wait();
	check(received.some(message => message.type === 'brokers' && message.action === 'revoke'
		&& message.chatId === state.chatId && message.id === 'shell'), 'revoke did not name the active chat and connection');
	show({ ...snapshot, chatId: 'other-chat', connections: [{ id: 'wrong', name: 'Wrong chat', kind: 'ssh', endpoint: 'x@y:22' }] });
	await wait();
	check(!panel.textContent?.includes('Wrong chat'), 'rendered another chat’s broker snapshot');
	show(snapshot);
	await wait();
	check(!doc.querySelector('.chip-broker'), 'revocation left the connection attached');
	const originalWidth = frame.style.width;
	frame.style.width = '320px';
	await wait();
	check(panel.scrollWidth <= panel.clientWidth + 1, 'composer overflows at 320 px');
	click('Manage connections');
	await wait();
	const settings = doc.querySelector<HTMLElement>('#brokers-content')!;
	check(settings && !settings.hidden, 'Manage connections did not open Brokers settings');
	check(settings.querySelectorAll('.broker-settings-group').length === 2, 'settings is missing a provider group');
	check(settings.textContent?.includes('Staging database') && settings.textContent.includes('App server'), 'settings is missing saved connections');
	const checkButton = settings.querySelector<HTMLButtonElement>('button[aria-label="Check App server"]')!;
	checkButton.focus();
	checkButton.click();
	await wait();
	check(checkButton.isConnected ? false : settings.textContent?.includes('Checking…'), 'Check shows no progress on its row');
	check(doc.activeElement?.getAttribute('aria-label') === 'Check App server', 'the rebuild after Check dropped the focus');
	const askedCheck = (id: string) => {
		const asked = received.filter(message => message.type === 'brokers' && message.action === 'check' && message.id === id).at(-1);
		return asked?.type === 'brokers' && asked.action === 'check' ? asked.requestId : '';
	};
	send({ type: 'brokers', chatId: state.chatId, checked: { id: 'shell', ok: false, requestId: askedCheck('shell') }, feedback: 'Connection failed.' });
	await wait();
	check(settings.querySelector('.broker-check.failed') && settings.querySelectorAll('.broker-check').length === 1, 'the check result is not on its own row');
	const add = [...settings.querySelectorAll('button')].find(item => item.textContent === 'Add SSH');
	check(add, 'settings has no Add SSH action');
	add!.click();
	await wait();
	const sshForm = settings.querySelector<HTMLFormElement>('form.broker-form')!;
	check(sshForm?.textContent?.includes('Host key fingerprint') && sshForm.textContent.includes('Fixed SSH command'),
		'SSH fields are not visible together');
	check(sshForm.querySelector('input[type="file"]') && sshForm.querySelector('input[type="password"]'),
		'SSH key picker or masked passphrase is missing');
	const fingerprint = [...sshForm.querySelectorAll('label')]
		.find(item => item.querySelector('.broker-form-label')?.textContent === 'Host key fingerprint')!.querySelector('input')!;
	fingerprint.value = 'garbage';
	check(fingerprint.validity.patternMismatch, 'the fingerprint pattern is not enforced (an invalid pattern is dropped in silence)');
	fingerprint.value = 'SHA256:' + 'aB+/'.repeat(10) + 'xyz';
	check(!fingerprint.validity.patternMismatch, 'a valid fingerprint is refused');
	[...sshForm.querySelectorAll('button')].find(item => item.textContent === 'Cancel')!.click();
	[...settings.querySelectorAll('button')].find(item => item.textContent === 'Add Postgres')!.click();
	const postgresForm = settings.querySelector<HTMLFormElement>('form.broker-form')!;
	const field = (label: string) => [...postgresForm.querySelectorAll('label')]
		.find(item => item.querySelector('.broker-form-label')?.textContent === label)!.querySelector('input')!;
	field('Connection name').value = 'Test connection';
	field('User').value = 'readonly';
	field('Hostname or IP').value = 'db.test';
	field('Database').value = 'example';
	field('Password').value = 'test-password';
	const tlsBox = postgresForm.querySelector<HTMLInputElement>('.broker-tls-input')!;
	check(tlsBox?.checked, 'Use SSL/TLS is not on by default');
	tlsBox.click();
	check(postgresForm.querySelector<HTMLElement>('.broker-tls-warning')!.hidden === false
		&& [...postgresForm.querySelectorAll<HTMLElement>('.broker-form-field')].find(item => item.textContent?.includes('TLS CA certificate'))!.hidden,
		'turning SSL/TLS off does not warn or does not hide the certificate');
	tlsBox.click();
	[...postgresForm.querySelectorAll('button')].find(item => item.textContent === 'Save connection')!.click();
	await wait();
	const saved = received.find(message => message.type === 'brokers' && message.action === 'add');
	check(saved?.type === 'brokers' && saved.action === 'add' && saved.form.kind === 'postgres'
		&& saved.form.host === 'db.test' && saved.form.port === '5432' && saved.form.password === 'test-password' && saved.form.writes === false,
		'settings did not submit the whole Postgres form');
	check(saved?.type === 'brokers' && saved.action === 'add' && saved.form.kind === 'postgres' && saved.form.noTls === undefined,
		'a new Postgres connection was saved without SSL/TLS by default');
	check(field('Password').value === '', 'submitted password stayed in the form');
	if (saved?.type === 'brokers' && saved.action === 'add') {
		send({ type: 'brokers', chatId: state.chatId, save: { requestId: saved.requestId, ok: false }, feedback: 'Enter the database name.' });
		await wait();
		check(postgresForm.querySelector('.broker-form-status')?.textContent?.includes('Enter the database name.'), 'a refused save does not say why in its form');
		field('Password').value = 'test-password';
		[...postgresForm.querySelectorAll('button')].find(item => item.textContent === 'Save connection')!.click();
		await wait();
		const again = received.filter(message => message.type === 'brokers' && message.action === 'add').at(-1);
		if (again?.type === 'brokers' && again.action === 'add') {
			send({ type: 'brokers', chatId: state.chatId, save: { requestId: again.requestId, ok: true }, feedback: 'Saved “Test connection”.' });
		}
	}
	await wait();
	check(settings.textContent?.includes('Saved “Test connection”.'), 'a successful save is not confirmed');
	check(!settings.querySelector('form.broker-form'), 'saved form remained open');
	// A Check still running when its connection is edited.
	settings.querySelector<HTMLButtonElement>('button[aria-label="Check Staging database"]')!.click();
	await wait();
	const staleCheck = askedCheck('database');
	// Edit: the form opens only with the details the host sends, filled, with the secrets left empty.
	settings.querySelector<HTMLButtonElement>('button[aria-label="Edit Staging database"]')!.click();
	await wait();
	check(received.some(message => message.type === 'brokers' && message.action === 'details' && message.id === 'database'),
		'Edit did not ask for the connection\'s details');
	check(!settings.querySelector('form.broker-form'), 'the edit form opened before its details arrived');
	send({ type: 'brokers', chatId: state.chatId, details: { id: 'database', kind: 'postgres', name: 'Staging database',
		host: 'db.test', port: 5432, username: 'readonly', database: 'app', writes: true, hasCa: true, noTls: true } });
	await wait();
	const editForm = settings.querySelector<HTMLFormElement>('form.broker-form')!;
	check(editForm?.querySelector('h3')?.textContent === 'Edit Postgres connection', 'the edit form is not titled as an edit');
	const editField = (label: string) => [...editForm.querySelectorAll('label')]
		.find(item => item.querySelector('.broker-form-label')?.textContent === label)!.querySelector('input')!;
	check(editField('Connection name').value === 'Staging database' && editField('Database').value === 'app'
		&& editForm.querySelector<HTMLInputElement>('.broker-writes-input')!.checked, 'the edit form is not filled with the connection');
	check(!editField('Password').required && editField('Password').value === '', 'the edit form asks for the password again');
	check(!editForm.querySelector<HTMLInputElement>('.broker-tls-input')!.checked && editForm.querySelector<HTMLElement>('.broker-remove-ca')!.hidden,
		'a connection saved without SSL/TLS opens with the box on, or offers its certificate');
	editForm.querySelector<HTMLInputElement>('.broker-tls-input')!.click();
	check(!editForm.querySelector<HTMLElement>('.broker-remove-ca')!.hidden, 'a saved certificate cannot be removed');
	editField('Hostname or IP').value = 'db2.test';
	[...editForm.querySelectorAll('button')].find(item => item.textContent === 'Save changes')!.click();
	await wait();
	const update = received.find(message => message.type === 'brokers' && message.action === 'update');
	check(update?.type === 'brokers' && update.action === 'update' && update.id === 'database' && update.form.kind === 'postgres'
		&& update.form.host === 'db2.test' && update.form.password === '' && update.form.writes === true && !update.form.removeCa && !update.form.noTls,
		'the edit did not submit the changed form for its connection');
	if (update?.type === 'brokers' && update.action === 'update') {
		send({ type: 'brokers', chatId: state.chatId, save: { requestId: update.requestId, ok: true }, feedback: 'Saved changes to “Staging database”.' });
	}
	await wait();
	check(!settings.querySelector('form.broker-form') && settings.textContent?.includes('Saved changes'), 'a saved edit did not close and confirm');
	send({ type: 'brokers', chatId: state.chatId, checked: { id: 'database', ok: true, requestId: staleCheck } });
	await wait();
	check(staleCheck && ![...settings.querySelectorAll<HTMLElement>('.broker-check')].some(item => item.dataset.state === 'ok'), 'a Check asked before the edit marks the edited connection');
	// A refused SSH edit asks again for the passphrase it cleared.
	settings.querySelector<HTMLButtonElement>('button[aria-label="Edit App server"]')!.click();
	await wait();
	send({ type: 'brokers', chatId: state.chatId, details: { id: 'shell', kind: 'ssh', name: 'App server', host: 'app.test', port: 22,
		username: 'deploy', fingerprint: 'SHA256:' + 'A'.repeat(43), action: 'Service status', command: 'uptime', hasPassphrase: true } });
	await wait();
	const sshEditForm = settings.querySelector<HTMLFormElement>('form.broker-form')!;
	[...sshEditForm.querySelectorAll('label')].find(item => item.querySelector('.broker-form-label')?.textContent === 'Key passphrase')!.querySelector('input')!.value = 'new-passphrase';
	[...sshEditForm.querySelectorAll('button')].find(item => item.textContent === 'Save changes')!.click();
	await wait();
	const sshUpdate = received.filter(message => message.type === 'brokers' && message.action === 'update').at(-1);
	if (sshUpdate?.type === 'brokers' && sshUpdate.action === 'update') {
		send({ type: 'brokers', chatId: state.chatId, save: { requestId: sshUpdate.requestId, ok: false }, feedback: 'Enter the fixed command.' });
	}
	await wait();
	check(sshEditForm.querySelector('.broker-form-status')?.textContent === 'Enter the fixed command. Enter the passphrase again.', 'a refused SSH edit does not say its passphrase was cleared');
	doc.querySelector<HTMLButtonElement>('button[aria-label="Close settings"]')?.click();
	frame.style.width = originalWidth;
	[...doc.querySelectorAll<HTMLButtonElement>('.composer-tab')].find(item => item.textContent === 'Chat')?.click();
	send({ type: 'state', state });
	await wait();
}
