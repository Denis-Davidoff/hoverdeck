import * as assert from 'node:assert';
import { test } from 'node:test';
import {
	agentPermissionFor, grantFromRequest, liveAgentAccess, matchAccount, readAgentAccessStore, readLoginAgentAccess, readLoginsAction, signInNext,
	spendAgentPermission, type SignInReason,
} from './loginsManager.ts';

test('reads well-formed actions', () => {
	assert.deepStrictEqual(readLoginsAction({ action: 'login', id: 'a1', op: 'copyPassword' }), { action: 'login', id: 'a1', op: 'copyPassword' });
	assert.deepStrictEqual(readLoginsAction({ action: 'deletePasskey', id: 'p' }), { action: 'deletePasskey', id: 'p' });
	assert.deepStrictEqual(readLoginsAction({ action: 'offerAgain', origin: 'https://a.example' }), { action: 'offerAgain', origin: 'https://a.example' });
	assert.deepStrictEqual(readLoginsAction({ action: 'export', extra: 1 }), { action: 'export' });
	assert.deepStrictEqual(readLoginsAction({ action: 'set', key: 'passkeys', value: false }), { action: 'set', key: 'passkeys', value: false });
});

test('refuses malformed actions', () => {
	assert.strictEqual(readLoginsAction(undefined), undefined);
	assert.strictEqual(readLoginsAction({ action: 'login', id: 'a', op: 'reveal' }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'login', id: '', op: 'copyUser' }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'login', id: 'x'.repeat(201), op: 'copyUser' }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'set', key: 'securityGuard', value: true }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'set', key: 'enabled', value: 'true' }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'offerAgain', origin: 5 }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'password', id: 'a' }), undefined);
});

test('no action carries a password', () => {
	const read = readLoginsAction({ action: 'login', id: 'a', op: 'password', password: 'hunter2' });
	assert.ok(read && !('password' in read));
});

test('agent access: who, what, until when, how many times', () => {
	const now = 1_000_000;
	const access = readLoginAgentAccess({ agents: ['claude', 'nope'], list: { mode: 'allow', uses: 2 }, fill: { mode: 'ask', until: now + 10, uses: 5 } })!;
	assert.deepStrictEqual(access, { agents: ['claude'], list: { mode: 'allow', uses: 2 }, fill: { mode: 'ask', until: now + 10 } });
	assert.strictEqual(agentPermissionFor(access, 'claude', 'list', now), 'allow');
	assert.strictEqual(agentPermissionFor(access, 'codex', 'list', now), 'off');
	assert.strictEqual(agentPermissionFor(access, 'claude', 'fill', now), 'ask');
	assert.strictEqual(agentPermissionFor(access, 'claude', 'fill', now + 10), 'off', 'past its time');
	const spent = spendAgentPermission(spendAgentPermission(access, 'list'), 'list');
	assert.strictEqual(spent.list?.uses, 0);
	assert.strictEqual(agentPermissionFor(spent, 'claude', 'list', now), 'ask', 'uses spent: asks again');
	assert.strictEqual(spendAgentPermission(access, 'fill'), access, 'an ask is not counted');
	assert.deepStrictEqual(liveAgentAccess(access, now + 10), { agents: ['claude'], list: { mode: 'allow', uses: 2 } });
	assert.strictEqual(liveAgentAccess({ agents: 'all', fill: { mode: 'allow', until: 5 } }, 6), undefined);
});

test('agent access: malformed grants are dropped, never repaired into something wider', () => {
	assert.strictEqual(readLoginAgentAccess({ agents: [], list: { mode: 'allow' } }), undefined);
	assert.strictEqual(readLoginAgentAccess({ agents: 'all' }), undefined, 'allows nothing');
	assert.strictEqual(readLoginAgentAccess({ agents: 'all', list: { mode: 'always' } }), undefined);
	assert.strictEqual(readLoginAgentAccess({ agents: 'all', fill: { mode: 'allow', uses: -1 } }), undefined);
	assert.strictEqual(readLoginAgentAccess({ agents: 'all', fill: { mode: 'allow', until: 'soon' } }), undefined);
	const store = readAgentAccessStore({ a: { agents: 'all', fill: { mode: 'ask' } }, b: { agents: 'x' }, '': { agents: 'all', list: { mode: 'ask' } } });
	assert.deepStrictEqual([...store.keys()], ['a']);
	assert.strictEqual(readAgentAccessStore([1, 2]).size, 0);
});

test('agent access requests from the view', () => {
	assert.deepStrictEqual(
		readLoginsAction({ action: 'agentAccess', id: 'a', agents: 'all', list: 'keep', fill: { mode: 'allow', durationMs: 3600000, uses: 3 } }),
		{ action: 'agentAccess', id: 'a', agents: 'all', list: 'keep', fill: { mode: 'allow', durationMs: 3600000, uses: 3 } });
	assert.deepStrictEqual(
		readLoginsAction({ action: 'agentAccess', id: 'a', agents: ['codex'], list: { mode: 'ask', uses: 3 }, fill: null }),
		{ action: 'agentAccess', id: 'a', agents: ['codex'], list: { mode: 'ask' }, fill: { mode: 'off' } }, 'uses count only for allow');
	assert.strictEqual(readLoginsAction({ action: 'agentAccess', id: 'a', agents: ['codex', 'evil'], list: { mode: 'ask' }, fill: null }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'agentAccess', id: 'a', agents: 'all', list: { mode: 'allow', durationMs: 10 * 366 * 86400000 }, fill: null }), undefined);
	assert.strictEqual(readLoginsAction({ action: 'agentAccess', id: 'a', agents: [], list: { mode: 'ask' }, fill: null }), undefined);
	assert.deepStrictEqual(grantFromRequest('all', { mode: 'allow', uses: 0 }, { mode: 'off' }, 1), { agents: 'all', list: { mode: 'allow', uses: 0 } }, 'spent uses are kept spent');
	const grant = grantFromRequest('all', { mode: 'allow', durationMs: 100, uses: 2 }, { mode: 'off' }, 1000);
	assert.deepStrictEqual(grant, { agents: 'all', list: { mode: 'allow', until: 1100, uses: 2 } });
	assert.strictEqual(grantFromRequest('all', { mode: 'off' }, { mode: 'off' }), undefined);
});

test('an account hint picks the closest tier of logins, case aside', () => {
	const logins = [
		{ id: 'a', username: 'admin@picto.com', title: 'Admin' },
		{ id: 'u', username: 'user@picto.com' },
		{ id: 'u2', username: 'User2@picto.com', title: 'Second user' },
	];
	assert.deepStrictEqual(matchAccount(logins, 'USER@picto.com').map(l => l.id), ['u']);
	assert.deepStrictEqual(matchAccount(logins, 'admin').map(l => l.id), ['a'], 'a login name wins over a substring');
	assert.deepStrictEqual(matchAccount(logins, 'user').map(l => l.id), ['u', 'u2'], 'a username prefix returns both matches for agent selection');
	assert.deepStrictEqual(matchAccount(logins, 'second').map(l => l.id), ['u2']);
	assert.deepStrictEqual(matchAccount(logins, 'nobody'), []);
	assert.deepStrictEqual(matchAccount(logins, '  ').map(l => l.id), ['a', 'u', 'u2']);
	assert.deepStrictEqual(matchAccount(logins, 'a'), [], 'one character matches only a whole name');
});

test('every way a sign-in stops names a next step, and the risky ones say what not to do', () => {
	const reasons: SignInReason[] = ['no_login', 'not_allowed', 'user_declined', 'needs_code', 'needs_user', 'rejected', 'timeout', 'no_form', 'wrong_code', 'no_account_match', 'choose_account'];
	for (const reason of reasons) {
		assert.ok(signInNext('password', reason, 'example.com').length > 20, reason);
	}
	assert.match(signInNext('password', 'rejected', 'example.com'), /do not retry/);
	assert.match(signInNext('consent', 'needs_user', 'example.com'), /never accept it yourself/);
	assert.match(signInNext('captcha', 'needs_user', 'example.com'), /browser_wait_for_login/);
	assert.match(signInNext('code', 'needs_code', 'example.com'), /browser_sign_in\(\{ code/);
	assert.match(signInNext('username', 'no_login', 'example.com'), /example\.com/);
	assert.match(signInNext('password', 'choose_account', 'example.com', true), /Choose an account from accounts.*browser_sign_in\(\{ id \}\)/);
	assert.match(signInNext('password', 'choose_account', 'example.com'), /No matching account is visible/);
	assert.match(signInNext('done', undefined, 'example.com'), /^Signed in/);
});

test('a request may keep the uses the host holds, never a count the view remembered', () => {
	const action = readLoginsAction({ action: 'agentAccess', id: 'a1', agents: 'all', list: 'keep', fill: { mode: 'allow', durationMs: 1000, keepUses: true } });
	assert.ok(action && action.action === 'agentAccess');
	assert.deepStrictEqual(action.fill, { mode: 'allow', durationMs: 1000, keepUses: true });
	const withCount = readLoginsAction({ action: 'agentAccess', id: 'a1', agents: 'all', list: 'keep', fill: { mode: 'allow', uses: 2, keepUses: true } });
	assert.ok(withCount && withCount.action === 'agentAccess');
	assert.deepStrictEqual(withCount.fill, { mode: 'allow', uses: 2 }, 'an explicit count wins');
	const keepDuration = readLoginsAction({ action: 'agentAccess', id: 'a1', agents: 'all', list: 'keep', fill: { mode: 'allow', uses: 1, keepDuration: true } });
	assert.ok(keepDuration && keepDuration.action === 'agentAccess');
	assert.deepStrictEqual(keepDuration.fill, { mode: 'allow', uses: 1, keepDuration: true });
	const newDuration = readLoginsAction({ action: 'agentAccess', id: 'a1', agents: 'all', list: 'keep', fill: { mode: 'allow', durationMs: 1000, keepDuration: true } });
	assert.ok(newDuration && newDuration.action === 'agentAccess');
	assert.deepStrictEqual(newDuration.fill, { mode: 'allow', durationMs: 1000 }, 'an explicit duration wins');
});
