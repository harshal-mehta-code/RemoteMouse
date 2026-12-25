import assert from 'node:assert/strict';
import test from 'node:test';
import { SENTINEL, TextMirror, chunk, diff } from '../../web/phone/typing';

/** What a text box on the computer would contain. */
function replay(values: string[]): string {
    const mirror = new TextMirror();
    let typed: string[] = [];
    for (const value of values) {
        const { del, text } = mirror.update(SENTINEL + value);
        typed = typed.slice(0, typed.length - del).concat([...text]);
    }
    return typed.join('');
}

test('mirrors plain typing', () => {
    assert.equal(replay(['h', 'he', 'hel', 'hello']), 'hello');
    assert.deepEqual(diff('hel', 'hell'), { del: 0, text: 'l' });
});

test('mirrors autocorrect, which rewrites earlier text', () => {
    assert.deepEqual(diff('teh', 'the '), { del: 2, text: 'he ' });
    assert.equal(replay(['i', 'i d', 'i dont', "I don't "]), "I don't ");
});

test('mirrors an IME replacing what it was composing', () => {
    assert.equal(replay(['k', 'か', 'かn', 'かん', '漢']), '漢');
});

test('mirrors edits in the middle', () => {
    assert.equal(replay(['one three', 'one two three']), 'one two three');
});

test('deletes an emoji as one character', () => {
    assert.deepEqual(diff('ok 👩‍👩‍👧', 'ok '), { del: 1, text: '' });
    assert.deepEqual(diff('👍', '👍🏽'), { del: 1, text: '👍🏽' });
});

test('backspace in an empty field still reaches the computer', () => {
    const mirror = new TextMirror();
    assert.deepEqual(mirror.update(SENTINEL.slice(1)), { del: 1, text: '' });
    assert.deepEqual(mirror.update(SENTINEL), { del: 0, text: '' });
});

test('clearing typed text deletes only that text', () => {
    const mirror = new TextMirror();
    mirror.update(SENTINEL + 'abc');
    assert.deepEqual(mirror.update(''), { del: 3, text: '' });
});

test('after a reset, earlier text is left alone', () => {
    const mirror = new TextMirror();
    mirror.update(SENTINEL + 'abc');
    mirror.reset();
    assert.deepEqual(mirror.update(SENTINEL + 'x'), { del: 0, text: 'x' });
});

test('long pastes are split without breaking characters', () => {
    const text = '😀'.repeat(2500);
    const parts = chunk({ del: 3, text });
    assert.equal(parts.length, 3);
    assert.equal(parts.map((p) => p.text).join(''), text);
    assert.deepEqual(parts.map((p) => p.del), [3, 0, 0]);
    assert.deepEqual(chunk({ del: 0, text: '' }), []);
    const wipe = chunk({ del: 1500, text: 'a' });
    assert.deepEqual(wipe, [{ del: 1000, text: '' }, { del: 500, text: 'a' }]);
});
