import type { Os } from '../../shared/protocol';
import { save, type Settings } from '../settings';
import { swipeHint } from '../shortcuts';
import { $, $$, buzz } from './dom';

export class SettingsSheet {
    private readonly dialog = $<HTMLDialogElement>('#settings');

    constructor(
        private readonly settings: Settings,
        private readonly changed: () => void,
    ) {
        const values = settings as unknown as Record<string, number | boolean>;
        for (const input of $$<HTMLInputElement>('input', this.dialog)) {
            input.addEventListener('input', () => {
                values[input.name] = input.type === 'range' ? input.valueAsNumber : input.checked;
                save('settings', this.settings);
                this.changed();
            });
        }
        $('#vibrate-row').hidden = !buzz.supported;

        const show = () => {
            for (const input of $$<HTMLInputElement>('input', this.dialog)) {
                if (input.type === 'range') input.valueAsNumber = values[input.name] as number;
                else input.checked = values[input.name] as boolean;
            }
        };
        show();
        $('#open-settings').addEventListener('click', () => {
            show();
            this.dialog.showModal();
            // showModal focuses the first control, which looks like a selection.
            (document.activeElement as HTMLElement | null)?.blur();
        });
        $('#close-settings').addEventListener('click', () => this.dialog.close());
        this.dialog.addEventListener('click', (event) => {
            if (event.target === this.dialog) this.dialog.close();
        });
    }

    onDisconnect(run: () => void): void {
        $('#disconnect').addEventListener('click', () => {
            this.dialog.close();
            run();
        });
    }

    onMatch(run: () => void): void {
        $('#point-match').addEventListener('click', () => {
            this.dialog.close();
            run();
        });
    }

    onForget(run: () => void): void {
        $('#forget').addEventListener('click', () => {
            this.dialog.close();
            run();
        });
    }

    setHost(name: string, os: Os): void {
        $('#settings-host').textContent = name;
        const gestures: [string, string][] = [
            ['Tap', 'Click'],
            ['Tap twice', 'Double-click'],
            ['Two-finger tap', 'Right-click'],
            ['Three-finger tap', 'Middle-click'],
            ['Two fingers', 'Scroll'],
            ['Pinch', 'Zoom'],
            ['Tap, then hold', 'Drag'],
            ['Three fingers up', swipeHint(os)],
            ['Three fingers sideways', 'Switch desktop'],
        ];
        $('#gestures').replaceChildren(
            ...gestures.flatMap(([gesture, result]) => {
                const dt = document.createElement('dt');
                const dd = document.createElement('dd');
                dt.textContent = gesture;
                dd.textContent = result;
                return [dt, dd];
            }),
        );
    }

    /** Hide what makes no sense before pairing. */
    setPaired(paired: boolean): void {
        $('#this-computer').hidden = !paired;
    }
}
