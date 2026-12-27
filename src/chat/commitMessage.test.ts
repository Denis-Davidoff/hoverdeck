import { strict as assert } from 'node:assert';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { cleanCommitMessage, commitContextLimit, commitFailureText, offlineCommitText, requestCommitMessage } from './commitMessage.ts';

test('commit messages accept a subject and body but reject empty, control and oversized output', () => {
	assert.equal(cleanCommitMessage(' fix: update footer\n\nExplain the change.\n'), 'fix: update footer\n\nExplain the change.');
	assert.equal(cleanCommitMessage('```text\nfix: update footer\n```'), 'fix: update footer');
	for (const text of ['', 'a'.repeat(121), 'bad\0message', 'ok\n\n' + 'x'.repeat(4000)]) { assert.throws(() => cleanCommitMessage(text)); }
});

for (const agent of ['claude', 'codex'] as const) {
	test(`commit generation uses the selected ${agent} model and effort, without tools or chat history`, async () => {
		if (process.platform === 'win32') { return; }
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commit-model-test-'));
		try {
			const binary = path.join(directory, 'fake-agent');
			const log = path.join(directory, 'request.json');
			await fs.writeFile(binary, `#!/usr/bin/env node
const fs = require('node:fs');
let text = '';
process.stdin.on('data', chunk => text += chunk);
process.stdin.on('end', () => {
 const args = process.argv.slice(2);
 const system = args.includes('--system-prompt') ? args[args.indexOf('--system-prompt') + 1]
  : fs.readFileSync(JSON.parse(args.find(a => a.startsWith('model_instructions_file=')).slice('model_instructions_file='.length)), 'utf8');
 fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({text, cwd: process.cwd(), args, system}));
 console.log(JSON.stringify(${agent === 'claude' ? "{result: 'fix: update Git footer'}" : "{type:'item.completed',item:{type:'agent_message',text:'fix: update Git footer'}}"}));
});\n`, { mode: 0o700 });
			assert.equal(await requestCommitMessage(binary, agent, 'selected-model', 'high', 'x'.repeat(200_000), new AbortController().signal, directory, 'Custom commit system instructions.'), 'fix: update Git footer');
			const request = JSON.parse(await fs.readFile(log, 'utf8'));
			assert.equal(request.system, 'Custom commit system instructions.');
			assert.equal(request.args[request.args.indexOf('--model') + 1], 'selected-model');
			assert.ok(request.args.includes(agent === 'claude' ? 'high' : 'model_reasoning_effort="high"'));
			assert.ok(!request.args.includes('--resume'));
			if (agent === 'claude') { assert.equal(request.args[request.args.indexOf('--tools') + 1], ''); }
			else { assert.ok(request.args.includes('shell_tool')); assert.ok(request.args.includes('read-only')); }
			assert.equal(request.text.length, commitContextLimit);
			assert.match(request.cwd, /ai-browser-commit-/);
			await assert.rejects(fs.stat(request.cwd), { code: 'ENOENT' });
		} finally { await fs.rm(directory, { recursive: true, force: true }); }
	});
}

test('generation errors and cancellation are reported instead of substituting a fallback message', async () => {
	const controller = new AbortController(); controller.abort();
	await assert.rejects(requestCommitMessage('/missing', 'codex', 'selected', 'high', 'diff', controller.signal));
	await assert.rejects(requestCommitMessage('/missing', 'claude', 'selected', undefined, 'diff', new AbortController().signal), /ENOENT/);
});

test('a failed request reads as its reason, never as the command line', () => {
	const exited = { code: 1 };
	// Offline: Claude Code prints its JSON result with the API error and exits 1, stderr empty.
	assert.equal(commitFailureText('claude', exited, JSON.stringify({ type: 'result', is_error: true, result: 'API Error: Connection error.' }), ''), offlineCommitText);
	assert.equal(commitFailureText('codex', exited, '{"type":"turn.failed","error":{"message":"stream disconnected before completion: error sending request"}}\n', ''), offlineCommitText);
	assert.equal(commitFailureText('claude', exited, '', 'getaddrinfo ENOTFOUND api.anthropic.com'), offlineCommitText);
	assert.equal(commitFailureText('claude', exited, JSON.stringify({ is_error: true, result: 'Invalid model: opus-9' }), ''), 'Invalid model: opus-9');
	assert.equal(commitFailureText('codex', exited, '', 'a\nb\nc\nlast three lines\n'), 'b\nc\nlast three lines');
	assert.equal(commitFailureText('claude', exited, '', ''), 'Claude Code exited with code 1 without saying why.');
	assert.equal(commitFailureText('claude', { killed: true, signal: 'SIGTERM' }, '', ''), 'Claude Code did not answer within 2 minutes. Check your internet connection and try again.');
	// Codex puts the same words before a provider's own error and a content filter: those are not the network.
	for (const reason of ['Incomplete response returned, reason: content_filter', 'The server had an error']) {
		const message = `stream disconnected before completion: ${reason}`;
		assert.equal(commitFailureText('codex', exited, JSON.stringify({ type: 'turn.failed', error: { message } }), ''), message);
	}
	// Killed at the timeout: what Codex always prints to stderr is not why.
	assert.equal(commitFailureText('codex', { killed: true, signal: 'SIGTERM' }, '', 'To disable approval prompts, pass X'), 'Codex did not answer within 2 minutes. Check your internet connection and try again.');
	for (const text of [commitFailureText('claude', exited, 'not json', ''), commitFailureText('claude', { code: 'ENOENT' }, '', '')]) {
		assert.doesNotMatch(text, /Command failed|--system-prompt/);
	}
});
