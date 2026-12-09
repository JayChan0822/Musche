const pressAnimations = new WeakMap();

export function playPressFeedback(element, { tint = false } = {}) {
  pressAnimations.get(element)?.cancel();
  if (!element.animate || element.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const pressed = { transform: 'scale(.985)' };
  const resting = { transform: 'none' };
  if (tint) {
    pressed.backgroundColor = 'var(--press-background)';
    resting.backgroundColor = 'var(--resting-background)';
  }
  pressAnimations.set(element, element.animate([pressed, resting], { duration: 150, easing: 'ease-out' }));
}
