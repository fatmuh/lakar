// Matematika preset transisi prototype: arah berarti arah gerak layar; left masuk dari kanan dan keluar ke kiri.
import { describe, expect, it } from 'vitest';
import { directionVector, prototypeEasing, transitionPreset } from './prototypeTransitions.js';

describe('prototype transition math', () => {
  it('directionVector memetakan arah gerak', () => {
    expect(directionVector('left')).toEqual({ x: -1, y: 0 });
    expect(directionVector('right')).toEqual({ x: 1, y: 0 });
    expect(directionVector('up')).toEqual({ x: 0, y: -1 });
    expect(directionVector('down')).toEqual({ x: 0, y: 1 });
  });

  it('slideIn left: incoming mulai +100% x (kanan) dan berakhir identitas; outgoing memudar', () => {
    const p = transitionPreset('slideIn', 'left');
    expect(p.incoming[0]).toMatchObject({ transform: 'translate(100%, 0%)' });
    expect(p.incoming.at(-1)).toMatchObject({ transform: 'translate(0%, 0%)' });
    expect(p.incomingZ).toBeGreaterThan(p.outgoingZ);
  });

  it('push left: incoming dan outgoing bergerak searah sebagai pasangan', () => {
    const p = transitionPreset('push', 'left');
    expect(p.incoming[0]).toMatchObject({ transform: 'translate(100%, 0%)' });
    expect(p.outgoing.at(-1)).toMatchObject({ transform: 'translate(-100%, 0%)' });
  });

  it('easing typed v17 dikompilasi; string legacy diteruskan untuk kompatibilitas', () => {
    expect(prototypeEasing('easeInOut')).toBe('cubic-bezier(0.42,0,0.58,1)');
    expect(prototypeEasing({ cubicBezier: [0.1, 0.2, 0.3, 1] })).toBe('cubic-bezier(0.1,0.2,0.3,1)');
    expect(prototypeEasing('ease-out')).toBe('ease-out');
  });
});
