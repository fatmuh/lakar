// Prototype transition preset math: direction means the direction the screen moves; left enters from the right and exits to the left.
import { describe, expect, it } from 'vitest';
import { directionVector, prototypeEasing, transitionPreset } from './prototypeTransitions.js';

describe('prototype transition math', () => {
  it('directionVector maps the motion direction', () => {
    expect(directionVector('left')).toEqual({ x: -1, y: 0 });
    expect(directionVector('right')).toEqual({ x: 1, y: 0 });
    expect(directionVector('up')).toEqual({ x: 0, y: -1 });
    expect(directionVector('down')).toEqual({ x: 0, y: 1 });
  });

  it('slideIn left: incoming starts at +100% x (right) and ends at identity; outgoing fades out', () => {
    const p = transitionPreset('slideIn', 'left');
    expect(p.incoming[0]).toMatchObject({ transform: 'translate(100%, 0%)' });
    expect(p.incoming.at(-1)).toMatchObject({ transform: 'translate(0%, 0%)' });
    expect(p.incomingZ).toBeGreaterThan(p.outgoingZ);
  });

  it('push left: incoming and outgoing move the same way as a pair', () => {
    const p = transitionPreset('push', 'left');
    expect(p.incoming[0]).toMatchObject({ transform: 'translate(100%, 0%)' });
    expect(p.outgoing.at(-1)).toMatchObject({ transform: 'translate(-100%, 0%)' });
  });

  it('typed v17 easing is compiled; legacy strings are passed through for compatibility', () => {
    expect(prototypeEasing('easeInOut')).toBe('cubic-bezier(0.42,0,0.58,1)');
    expect(prototypeEasing({ cubicBezier: [0.1, 0.2, 0.3, 1] })).toBe('cubic-bezier(0.1,0.2,0.3,1)');
    expect(prototypeEasing('ease-out')).toBe('ease-out');
  });
});
