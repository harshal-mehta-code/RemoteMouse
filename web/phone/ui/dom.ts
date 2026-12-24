/** Look up an element that `index.html` is known to contain. */
export function $<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
    const element = root.querySelector<T>(selector);
    if (!element) throw new Error(`missing ${selector}`);
    return element;
}

export function $$<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T[] {
    return [...root.querySelectorAll<T>(selector)];
}

/** Short buzz. Android only; iOS has no way to do this from a web page. */
export function buzz(ms: number): void {
    if (buzz.enabled) navigator.vibrate?.(ms);
}
buzz.enabled = true;
buzz.supported = 'vibrate' in navigator;

const REPEAT_DELAY_MS = 400;
const REPEAT_MS = 80;

/**
 * Run `action` when a button is pressed, not when it is let go, so that it feels
 * like a key. With `repeat`, keep going while it is held.
 *
 * Buttons inside a scrolling row must wait for a completed tap instead, or
 * scrolling the row would press them: pass `onTap`.
 */
export function onPress(
    button: HTMLElement,
    action: () => void,
    { repeat = false, onTap = false }: { repeat?: boolean; onTap?: boolean } = {},
): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
        clearTimeout(timer);
        timer = undefined;
        button.classList.remove('held');
    };
    const again = () => {
        action();
        timer = setTimeout(again, REPEAT_MS);
    };

    // Keeps focus, and so the phone's keyboard, where it was.
    button.addEventListener('mousedown', (event) => event.preventDefault());

    if (!onTap) {
        button.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            stop();
            button.classList.add('held');
            buzz(8);
            action();
            if (repeat) timer = setTimeout(again, REPEAT_DELAY_MS);
        });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'lostpointercapture']) {
            button.addEventListener(type, stop);
        }
    } else if (repeat) {
        // Holding still repeats; a scroll cancels the pointer first.
        let repeated = false;
        button.addEventListener('pointerdown', () => {
            repeated = false;
            stop();
            timer = setTimeout(() => {
                repeated = true;
                again();
            }, REPEAT_DELAY_MS);
        });
        for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
            button.addEventListener(type, stop);
        }
        button.addEventListener('click', (event) => {
            if (repeated) event.stopImmediatePropagation();
        });
    }

    button.addEventListener('click', (event) => {
        // `detail` is 0 for keyboards and screen readers, which press nothing.
        if (!onTap && event.detail !== 0) return;
        buzz(8);
        action();
    });
    button.addEventListener('contextmenu', (event) => event.preventDefault());
}
