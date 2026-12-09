type HapticStyle = 'light' | 'medium' | 'success';

const PATTERNS: Record<HapticStyle, number | number[]> = {
  light: 10,
  medium: 20,
  success: [12, 40, 18],
};

export function triggerHaptic(style: HapticStyle = 'light'): void {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    navigator.vibrate(PATTERNS[style]);
  }
}
