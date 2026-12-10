import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transpileModule } from 'typescript';

const source = readFileSync('preview-src/chat.ts', 'utf8');
const lift = (name: string) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(source)![0];

function fixture() {
	const env = {
		state: { running: false, attachments: [] as any[], surface: undefined as string | undefined },
		posted: [] as any[], clipboardClip: undefined as any, clipboardPeekedAt: 0, pendingPasteCount: 0,
		Date, post(message: unknown) { env.posted.push(message); },
	};
	const code = ['canPasteHere', 'pasteChipShown', 'peekClipboard'].map(lift).join('\n');
	const fns = runInNewContext(transpileModule(code, {}).outputText + '\n({ pasteChipShown, peekClipboard });', env);
	return { env, ...fns };
}

test('the clipboard is asked at most every 400 ms unless forced', () => {
	const f = fixture();
	f.peekClipboard();
	f.peekClipboard();
	assert.equal(JSON.stringify(f.env.posted), JSON.stringify([{ type: 'composerClipboard', action: 'peek' }]));
	f.peekClipboard(true);
	assert.equal(JSON.stringify(f.env.posted[1]), JSON.stringify({ type: 'composerClipboard', action: 'peek', fresh: true }), 'a forced look asks the OS again');
});

test('the Paste badge shows while the clipboard holds something to paste, whatever the box holds or the agent does', () => {
	const f = fixture();
	assert.equal(f.pasteChipShown(), false);
	f.env.clipboardClip = { kind: 'image', label: 'Paste image' };
	assert.equal(f.pasteChipShown(), true);
	f.env.state.running = true;
	f.env.state.attachments = [{ kind: 'file' }];
	assert.equal(f.pasteChipShown(), true);
	f.env.pendingPasteCount = 1;
	assert.equal(f.pasteChipShown(), false, 'not while a paste is still being attached');
});

test('no Paste badge and no clipboard reads away from the editor', () => {
	const f = fixture();
	f.env.clipboardClip = { kind: 'text', label: 'Paste text' };
	f.env.state.surface = 'chrome';
	assert.equal(f.pasteChipShown(), false);
	f.peekClipboard(true);
	assert.equal(f.env.posted.length, 0);
});

test('a paste answer that lands after a switch to another conversation is not typed into its box', () => {
	const typed: string[] = [];
	const env: any = {
		state: { chatId: 'b' }, clipboardClip: undefined, pasteChipLabel: undefined, pasteRequestedFor: 'a',
		input: { focus() {} }, insertIntoInput: (t: string) => typed.push(t),
		pasteAttachmentTokens: () => false, renderAttachments() {}, attachmentHover: { preview() {} }, Event: class { type: string; constructor(type: string) { this.type = type; } },
	};
	const answer = runInNewContext(transpileModule(lift('composerClipboardAnswer'), {}).outputText + '\ncomposerClipboardAnswer;', env);
	answer(true, 'secret');
	assert.deepEqual(typed, []);
	assert.equal(env.pasteRequestedFor, undefined);
	env.pasteRequestedFor = 'b';
	answer(true, 'hello');
	assert.deepEqual(typed, ['hello']);
});

test('a preview answer fills the hover card that asked for it', () => {
	const shown: [string, unknown][] = [];
	const env: any = {
		state: { chatId: 'a' }, clipboardClip: undefined, pasteChipLabel: undefined, pasteRequestedFor: undefined, clipboardPreviewKey: 'clipboard:3',
		renderAttachments() {}, attachmentHover: { preview: (key: string, p: unknown) => shown.push([key, p]) },
	};
	const answer = runInNewContext(transpileModule(lift('composerClipboardAnswer'), {}).outputText + '\ncomposerClipboardAnswer;', env);
	answer(true, undefined, 'hello');
	assert.equal(JSON.stringify(shown), JSON.stringify([['clipboard:3', { text: 'hello' }]]));
});

test('the badge takes the words of what the clipboard holds, and a picture fills its card', () => {
	const shown: [string, unknown][] = [];
	const label = { textContent: '' };
	let renders = 0;
	const env: any = {
		state: { chatId: 'a' }, clipboardClip: undefined, pasteChipLabel: label, pasteRequestedFor: undefined, clipboardPreviewKey: 'clipboard:4',
		renderAttachments: () => { renders++; }, attachmentHover: { preview: (key: string, p: unknown) => shown.push([key, p]) },
	};
	const answer = runInNewContext(transpileModule(lift('composerClipboardAnswer'), {}).outputText + '\ncomposerClipboardAnswer;', env);
	answer(false, undefined, undefined, { kind: 'image', label: 'Paste image' });
	assert.equal(label.textContent, 'Paste image');
	assert.equal(renders, 1, 'the row is rebuilt when the badge comes');
	answer(false, undefined, undefined, { kind: 'image', label: 'Paste image' });
	assert.equal(renders, 1, 'and not again for the same answer');
	answer(false, undefined, '512 × 512', { kind: 'image', label: 'Paste image' }, 'data:image/png;base64,iVBORw0KGgo=');
	assert.equal(JSON.stringify(shown), JSON.stringify([['clipboard:4', { image: 'data:image/png;base64,iVBORw0KGgo=', text: '512 × 512' }]]));
	answer(false, undefined, undefined, undefined);
	assert.equal(env.clipboardClip, undefined);
	assert.equal(renders, 2, 'and the badge goes when nothing can be pasted');
});
