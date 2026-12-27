/** The Point button, and everything that can stand between it and pointing. */
import type { Connection } from '../connection';
import { Motion } from '../motion';
import { reachable, secureAddress } from '../secure-page';
import type { Outbox } from '../outbox';
import { load, save, type Settings } from '../settings';
import type { Angle } from '../wand';
import { $, buzz } from './dom';
import type { Pad } from './pad';

export interface Obstacle {
    title: string;
    text: string;
    action?: [label: string, run: () => void];
}

const BACK = 'Use the trackpad';
/** Angles that a screen's diagonal can plausibly cover. */
const MIN_DIAGONAL = 8;
const MAX_DIAGONAL = 100;

export class Pointing {
    private readonly button = $('#point');
    private readonly motion: Motion;
    private on = false;
    private busy = false;
    /** Shown over the trackpad until dealt with. */
    obstacle: Obstacle | null = null;

    constructor(
        private readonly pad: Pad,
        private readonly outbox: Outbox,
        private readonly settings: Settings,
        private readonly connection: Connection,
        /** Whether this page may use the motion sensors. */
        private readonly secure: boolean,
        private readonly changed: () => void,
    ) {
        this.motion = new Motion({
            tilt: (beta, gamma) => pad.wand.tilt(beta, gamma),
            turn: (rate, seconds) => {
                // Hands do other things with the phone meanwhile.
                pad.wand.suspended =
                    this.obstacle !== null || !$('#typing').hidden || $<HTMLDialogElement>('#settings').open;
                pad.turn(rate, seconds);
            },
        });
        this.button.addEventListener('click', () => {
            buzz(8);
            if (this.on || this.obstacle) this.turnOff();
            else if (secure) void this.turnOn(true);
            else void this.leave();
        });
        if (secure && load('pointing') !== false) void this.turnOn(false);
    }

    /** The computer can be reached from a secure page, or not. */
    refresh(): void {
        const ready = this.connection.status === 'ready';
        this.button.hidden = !this.secure && !(ready && this.connection.point);
    }

    private async turnOn(tapped: boolean): Promise<void> {
        if (this.busy) return;
        this.busy = true;
        const result = await this.motion.start(tapped);
        this.busy = false;
        this.on = result === 'on';
        this.obstacle = null;
        if (this.on) {
            save('pointing', true);
        } else if (result === 'needsTap') {
            this.obstacle = {
                title: 'Point at your screen',
                text: 'Your phone will ask to share its motion. That is how it knows where you point.',
                action: ['Start pointing', () => void this.turnOn(true)],
            };
        } else if (result === 'denied') {
            this.obstacle = {
                title: 'Motion access is off',
                text: 'Close this tab, open it again from the trackpad page, and choose Allow when asked.',
                action: [BACK, () => this.turnOff()],
            };
        } else {
            this.obstacle = {
                title: 'No motion sensor',
                text: 'This device or browser doesn’t share the sensor that pointing needs.',
                action: [BACK, () => this.turnOff()],
            };
        }
        this.show();
    }

    /** Learn how large the screen looks from here, by aiming at two corners. */
    match(): void {
        if (!this.on) return;
        this.askFor('top left', 'Set', (from) =>
            this.askFor('bottom right', 'Done', (to) => this.matched(from, to)),
        );
    }

    private askFor(corner: string, label: string, then: (aimed: Angle) => void): void {
        this.obstacle = {
            title: `Aim at the ${corner} corner`,
            text: `Point the top of your phone at the ${corner} corner of the screen, then tap ${label}.`,
            action: [label, () => then(this.pad.wand.aimed)],
        };
        this.changed();
    }

    private matched(from: Angle, to: Angle): void {
        const [width, height] = this.pad.screen;
        const diagonal = Math.hypot(to.x - from.x, to.y - from.y);
        if (to.x <= from.x || to.y <= from.y || diagonal < MIN_DIAGONAL || diagonal > MAX_DIAGONAL) {
            this.obstacle = {
                title: 'That didn’t look like two corners',
                text: 'Aim at the top left corner first, then at the bottom right.',
                action: ['Try again', () => this.match()],
            };
            this.changed();
            return;
        }
        this.settings.pointSpan = (diagonal * width) / Math.hypot(width, height);
        this.settings.pointSpeed = 1;
        save('settings', this.settings);
        // The phone points at that corner, so take the pointer there. The edges
        // stop it, wherever it was.
        this.pad.wand.realign();
        this.outbox.move(width, height);
        this.obstacle = null;
        this.changed();
    }

    private turnOff(): void {
        this.on = false;
        this.obstacle = null;
        this.motion.stop();
        save('pointing', false);
        this.show();
    }

    private show(): void {
        this.button.setAttribute('aria-pressed', String(this.on));
        this.pad.setAiming(this.on);
        this.changed();
    }

    /** Off to the secure page, once sure that it will load. */
    private async leave(): Promise<void> {
        const point = this.connection.point;
        const address = point && secureAddress(point);
        if (!address || this.busy) return;
        this.busy = true;
        this.button.classList.add('held');
        const ok = await reachable(address);
        this.button.classList.remove('held');
        this.busy = false;
        if (ok) {
            location.assign(address);
            return;
        }
        this.obstacle = {
            title: 'Pointing needs the internet to start',
            text: 'Browsers only share a phone’s motion with secure pages, so it opens one from the web. After that, everything goes straight to your computer.',
            action: [BACK, () => this.turnOff()],
        };
        this.changed();
    }
}
