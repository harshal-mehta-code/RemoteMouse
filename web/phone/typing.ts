/**
 * Mirrors a phone text field onto the computer.
 *
 * Phone keyboards do not send key presses. They edit text: swipe typing inserts
 * whole words, autocorrect rewrites earlier ones, and IMEs keep revising until
 * a word is chosen. So rather than listening for keys, this compares the field
 * before and after each change and sends the difference as deletions followed by
 * new text.
 */
import { MAX_DELETE, MAX_TEXT_CHARS } from '../shared/protocol';

/**
 * Invisible characters kept at the start of the field. Without something to
 * delete, most phone keyboards report nothing when backspace is pressed.
 */
export const SENTINEL = '\u200b\u200b';

export interface Edit {
    del: number;
    text: string;
}

const segmenter =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
        ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
        : null;

/** Split into what a person, and a backspace key, would call characters. */
function characters(text: string): string[] {
    return segmenter ? Array.from(segmenter.segment(text), (s) => s.segment) : Array.from(text);
}

/** The edit that turns `before` into `after`, given a caret at the end. */
export function diff(before: string, after: string): Edit {
    const a = characters(before);
    const b = characters(after);
    let same = 0;
    while (same < a.length && same < b.length && a[same] === b[same]) same++;
    return { del: a.length - same, text: b.slice(same).join('') };
}

export class TextMirror {
    private sent = '';

    /** Interpret the field's new raw value. */
    update(value: string): Edit {
        const text = value.replaceAll('\u200b', '');
        const ateSentinel = value.length - text.length < SENTINEL.length;
        const edit = diff(this.sent, text);
        // Backspace with nothing left to delete here still means backspace there.
        if (ateSentinel && this.sent === '' && text === '') edit.del = 1;
        this.sent = text;
        return edit;
    }

    /**
     * Forget the current text. Called whenever the caret on the computer may
     * have moved, after which earlier text must not be edited.
     */
    reset(): void {
        this.sent = '';
    }

    /** Put back earlier text, when an edit turned out to be a shortcut. */
    restore(text: string): void {
        this.sent = text;
    }

    get text(): string {
        return this.sent;
    }
}

/** Split an edit into messages within the protocol's limits. */
export function chunk({ del, text }: Edit): Edit[] {
    const points = Array.from(text);
    const out: Edit[] = [];
    do {
        out.push({
            del: Math.min(del, MAX_DELETE),
            // Deletions must all happen before any typing.
            text: del > MAX_DELETE ? '' : points.splice(0, MAX_TEXT_CHARS).join(''),
        });
        del = Math.max(0, del - MAX_DELETE);
    } while (del > 0 || points.length > 0);
    return out.filter((e) => e.del > 0 || e.text !== '');
}
