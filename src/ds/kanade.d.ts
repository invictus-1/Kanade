import type * as React from 'react';

export type Hand = 'right' | 'left';
export type IconName = 'play' | 'pause' | 'stop' | 'skip-back' | 'skip-forward' | 'loop' | 'metronome' | 'hourglass' | 'search' | 'home' | 'library' | 'keys' | 'headphones' | 'settings' | 'volume' | 'heart' | 'check' | 'x' | 'plus' | 'more' | 'chevron-right' | 'chevron-down' | 'import' | 'folder' | 'music' | 'light' | 'record' | 'warn' | 'info' | 'palette';

export interface IconProps { name: IconName; size?: 16 | 20 | 24 | number; strokeWidth?: number; label?: string; className?: string }
export declare function Icon(props: IconProps): React.ReactElement;

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> { variant?: 'primary' | 'secondary' | 'ghost' | 'royal'; size?: 'sm' | 'md' | 'lg'; icon?: IconName; iconRight?: IconName }
export declare function Button(props: ButtonProps): React.ReactElement;

export interface IconButtonProps { icon: IconName; label: string; altIcon?: IconName; active?: boolean; variant?: 'quiet' | 'outline' | 'play'; size?: 'sm' | 'md' | 'lg'; disabled?: boolean; onClick?: () => void; className?: string }
export declare function IconButton(props: IconButtonProps): React.ReactElement;

export interface SegmentedOption { value: string; label: string; icon?: IconName; swatch?: Hand }
export interface SegmentedControlProps { options: SegmentedOption[]; value?: string; defaultValue?: string; onChange?: (value: string) => void; label: string; size?: 'sm' | 'md'; className?: string }
export declare function SegmentedControl(props: SegmentedControlProps): React.ReactElement;

export interface SliderProps { label: string; value?: number; defaultValue?: number; min?: number; max?: number; step?: number; unit?: string; format?: (v: number) => string; marks?: string[]; onChange?: (v: number) => void; className?: string }
export declare function Slider(props: SliderProps): React.ReactElement;

export interface ToggleProps { label: string; description?: string; checked?: boolean; defaultChecked?: boolean; disabled?: boolean; onChange?: (checked: boolean) => void; className?: string }
export declare function Toggle(props: ToggleProps): React.ReactElement;

export interface TagProps { tone?: 'neutral' | 'gold' | 'royal' | 'good' | 'miss' | 'warn'; icon?: IconName; children?: React.ReactNode; className?: string }
export declare function Tag(props: TagProps): React.ReactElement;

export interface SearchFieldProps extends React.InputHTMLAttributes<HTMLInputElement> { label?: string; shortcut?: string | false }
export declare function SearchField(props: SearchFieldProps): React.ReactElement;

export interface NavItem { id: string; label: string; icon: IconName; count?: number }
export interface NavRailProps { items?: NavItem[]; active?: string; defaultActive?: string; onChange?: (id: string) => void; footer?: React.ReactNode; className?: string }
export declare function NavRail(props: NavRailProps): React.ReactElement;

export interface DifficultyMeterProps { level: 1 | 2 | 3 | 4 | 5; showLabel?: boolean; className?: string }
export declare function DifficultyMeter(props: DifficultyMeterProps): React.ReactElement;

export interface SongCardProps { title: string; composer: string; difficulty: 1 | 2 | 3 | 4 | 5; duration: string; progress?: number; favorite?: boolean; selected?: boolean; onClick?: () => void; className?: string }
export declare function SongCard(props: SongCardProps): React.ReactElement;

export interface SongRowProps { index?: number; title: string; composer: string; difficulty: 1 | 2 | 3 | 4 | 5; duration: string; best?: number; favorite?: boolean; playing?: boolean; className?: string }
export declare function SongRow(props: SongRowProps): React.ReactElement;

export type KeyEffect = 'bloom' | 'ripple' | 'rise' | 'off';
export type EffectIntensity = 'subtle' | 'normal' | 'vivid';
/** `low`/`high` are aliases of `from`/`to`; use them on a design canvas, where `from` is a reserved attribute. */
export interface KeyboardProps { from?: number; to?: number; low?: number; high?: number; pressed?: Record<number, Hand | 'miss'>; hints?: Record<number, Hand>; effect?: KeyEffect; intensity?: EffectIntensity; labels?: 'c' | 'all' | 'none'; height?: number; label?: string; className?: string }
export declare function Keyboard(props: KeyboardProps): React.ReactElement;

export interface KeyEffectsProps { enabled?: boolean; effect?: Exclude<KeyEffect, 'off'>; intensity?: EffectIntensity; className?: string }
export declare function KeyEffects(props: KeyEffectsProps): React.ReactElement;

export interface Note { midi: number; start: number; dur: number; hand: Hand; finger?: 1 | 2 | 3 | 4 | 5 }
export interface NoteHighwayProps { notes?: Note[]; from?: number; to?: number; low?: number; high?: number; now?: number; playing?: boolean; speed?: number; loopLength?: number; window?: number; height?: number; keyHeight?: number; labels?: 'finger' | 'name' | 'none'; keyLabels?: 'c' | 'all' | 'none'; effect?: KeyEffect; intensity?: EffectIntensity; pressed?: Record<number, Hand | 'miss'>; className?: string }
export declare function NoteHighway(props: NoteHighwayProps): React.ReactElement;

export interface TransportBarProps { title: string; composer?: string; position?: number; duration?: number; loop?: [number, number]; tempo?: number; hand?: 'left' | 'both' | 'right'; wait?: boolean; playing?: boolean; onPlayChange?: (playing: boolean) => void; className?: string }
export declare function TransportBar(props: TransportBarProps): React.ReactElement;

export interface ScoreHUDProps { accuracy: number; streak: number; score: number; judgement?: 'Perfect' | 'Good' | 'Miss'; judgeKey?: number; countUp?: boolean; className?: string;
  /** What it says, in the app's language. */
  words?: { accuracy: string; streak: string; score: string; judgement: Record<'Perfect' | 'Good' | 'Miss', string>; percent: (n: number) => string; number: (n: number) => string } }
export declare function ScoreHUD(props: ScoreHUDProps): React.ReactElement;

export interface ThemeCardProps { theme: 'noir' | 'ivory' | 'amethyst' | 'velvet' | 'rosewood'; name: string; description: string; selected?: boolean; onClick?: () => void; className?: string }
export declare function ThemeCard(props: ThemeCardProps): React.ReactElement;

export interface InstallerPanelProps { stage?: 'welcome' | 'location' | 'installing' | 'ready'; progress?: number; autoplay?: boolean; className?: string }
export declare function InstallerPanel(props: InstallerPanelProps): React.ReactElement;

export interface ToastProps { tone?: 'info' | 'good' | 'warn' | 'miss'; title: string; message?: string; icon?: IconName; action?: string; onAction?: () => void; onClose?: () => void; closeLabel?: string; className?: string }
export declare function Toast(props: ToastProps): React.ReactElement;

declare global {
  interface Window {
    Kanade: {
      Icon: typeof Icon; Button: typeof Button; IconButton: typeof IconButton; SegmentedControl: typeof SegmentedControl; Slider: typeof Slider; Toggle: typeof Toggle; Tag: typeof Tag; SearchField: typeof SearchField; NavRail: typeof NavRail; DifficultyMeter: typeof DifficultyMeter; SongCard: typeof SongCard; SongRow: typeof SongRow; Keyboard: typeof Keyboard; KeyEffects: typeof KeyEffects; NoteHighway: typeof NoteHighway; TransportBar: typeof TransportBar; ScoreHUD: typeof ScoreHUD; ThemeCard: typeof ThemeCard; InstallerPanel: typeof InstallerPanel; Toast: typeof Toast;
      DEMO_SONG: Note[];
    };
  }
}
