/** The PIN screen. */
import type { DenyReason, PairMethod } from '../../shared/protocol';
import { $, $$, buzz } from './dom';

const LENGTH = 6;

export class Pairing {
    private readonly input = $<HTMLInputElement>('#pin-input');
    private readonly cells = $$('#pin-cells i');
    private readonly message = $('#pin-message');
    private lockTimer?: ReturnType<typeof setInterval>;
    /** Whether a full PIN has been handed over and not yet answered. */
    private submitted = false;

    constructor(private readonly submit: (pin: string) => void) {
        this.input.addEventListener('input', () => {
            this.input.value = this.input.value.replace(/\D/g, '').slice(0, LENGTH);
            this.message.textContent = '';
            this.render();
            // Nothing left to decide once the last digit is in.
            this.trySubmit();
        });
        this.input.addEventListener('focus', () => this.render());
        $('#pin-form').addEventListener('submit', (event) => {
            event.preventDefault();
            this.trySubmit();
        });
        this.render();
    }

    setHost(name: string): void {
        $('#pairing-host').textContent = name;
    }

    /** The PIN screen is showing and the computer is ready for a code. */
    show(): void {
        // The connection dropped after typing: carry on where it left off.
        if (this.submitted) this.submit(this.input.value);
        else this.input.focus({ preventScroll: true });
    }

    reset(): void {
        this.submitted = false;
        this.input.value = '';
        this.message.textContent = '';
        this.unlock();
        this.render();
    }

    explain(message: string): void {
        this.message.textContent = message;
    }

    denied(reason: DenyReason, retryAfter: number, method: PairMethod | null): void {
        this.submitted = false;
        this.input.value = '';
        this.render();
        if (reason === 'unknownDevice') {
            this.explain('This phone is no longer paired. Pair it again to continue.');
        } else if (reason === 'lockedOut') {
            this.lock(retryAfter);
        } else if (method === 'qr') {
            this.explain('That code has expired. Scan the one on screen now, or type the PIN.');
        } else {
            buzz(40);
            const pin = $('#pin');
            pin.classList.remove('wrong');
            void pin.offsetWidth; // Restart the animation.
            pin.classList.add('wrong');
            this.explain('That PIN isn’t right. Check the RemoteMouse window and try again.');
        }
    }

    private trySubmit(): void {
        if (this.submitted || this.input.value.length !== LENGTH) return;
        this.submitted = true;
        this.submit(this.input.value);
    }

    /** Count down, so that nobody has to guess when to try again. */
    private lock(seconds: number): void {
        this.unlock();
        const until = Date.now() + seconds * 1000;
        this.input.disabled = true;
        const tick = () => {
            const left = Math.ceil((until - Date.now()) / 1000);
            if (left <= 0) {
                this.unlock();
                this.explain('You can try again now. The PIN has changed.');
                this.input.focus({ preventScroll: true });
                return;
            }
            const wait = left > 90 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`;
            this.explain(`Too many wrong PINs. Try again in ${wait}, or scan the code instead.`);
        };
        this.lockTimer = setInterval(tick, 1000);
        tick();
    }

    private unlock(): void {
        clearInterval(this.lockTimer);
        this.input.disabled = false;
    }

    private render(): void {
        const digits = this.input.value;
        this.cells.forEach((cell, i) => {
            cell.textContent = digits[i] ?? '';
            cell.classList.toggle('next', i === Math.min(digits.length, LENGTH - 1));
        });
    }
}
