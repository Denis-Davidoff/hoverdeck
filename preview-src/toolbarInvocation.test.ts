import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transpileModule } from 'typescript';

const source = readFileSync('preview-src/chat.ts', 'utf8');
const lift = (name: string) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(source)![0];
const pattern = /const attachmentTokenPattern = [^\n]*/.exec(source)![0];

test('an attachment badge typed after "/skill" is not one of its arguments', () => {
	const skill = { name: 'review', params: [{ name: 'focus' }] };
	const two = { name: 'pair', params: [{ name: 'a' }, { name: 'b' }] };
	const invoke = runInNewContext(transpileModule([pattern, lift('toolbarInvocation')].join('\n'), {}).outputText + '\ntoolbarInvocation;', {
		state: {}, visibleToolbar: () => [skill, two],
	});
	assert.deepEqual(JSON.parse(JSON.stringify(invoke('/review [@3 shot.png] the header').values)), { focus: 'the header' });
	assert.deepEqual(JSON.parse(JSON.stringify(invoke('/review [@3 shot.png]').values)), {});
	assert.deepEqual(JSON.parse(JSON.stringify(invoke('/pair x [@1 a.txt] y').values)), { a: 'x', b: 'y' });
});

test('running a "/skill" message keeps the badges in the box', () => {
	assert.match(lift('send'), /assignInput\(tokensIn\(text\)\.map\(t => text\.slice\(t\.start, t\.end\)\)\.join\(' '\)\)/);
});
