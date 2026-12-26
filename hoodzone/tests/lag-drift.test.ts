import { describe, expect, it } from 'vitest';
import type { Island } from '../shared/src/island';
import { createMoveState, stepMove, WALK_SPEED } from '../shared/src/movement';
import { BTN, type MoveOptions, type MoveState, type PlayerInput, type SelfSnap } from '../shared/src/protocol';
import { Predictor } from '../client/src/net/prediction';

const OPTS: MoveOptions = { ads: false, speedScale: 1, canSprint: true };
const island = {
  size: 100, half: 50, buildings: [],
  heightAt: (x: number) => x <= 2 ? 2 : -20,
  surfaceAt: (x: number) => x <= 2 ? 2 : -20,
} as unknown as Island;
const input = (buttons: number, dt = 1 / 60, seq = 0): PlayerInput => ({ buttons, dt, seq, yaw: 0, pitch: 0, slot: 0, viewTick: 0 });
const copy = (s: MoveState): MoveState => ({ ...s, vault: s.vault ? { ...s.vault } : null });

describe('lag drift: release and delayed correction', () => {
  it.each([1 / 240, 1 / 60, 1 / 30, .05])('stops on the last bit of bridge at dt=%f', dt => {
    const s = createMoveState(island, 1.98, 0);s.vx = WALK_SPEED;
    for (let i = 0; i < 2 / dt; i++) stepMove(island, s, input(0, dt), OPTS);
    expect(s.x).toBe(1.98);expect(s.y).toBe(2);expect(s.grounded).toBe(true);expect(s.vx).toBe(0);
  });

  it('does not slowly move a stopped view after delayed authoritative correction', () => {
    const pred = new Predictor(island, createMoveState(island, 1.7, 0));
    const sent = pred.createInput(input(0), OPTS), server = copy(pred.state);server.x = 1.9;
    pred.reconcile({ ack: sent.seq, move: server } as SelfSnap, OPTS);
    const stopped = pred.renderPosition();
    for (let i = 0; i < 120; i++) pred.update(1 / 60);
    expect(pred.renderPosition().x).toBe(stopped.x);expect(pred.renderOffset.x).toBe(0);
    expect(pred.state.x).toBe(1.9); // authoritative correction is still applied
  });

  it('does not render a grounded correction through the edge of a bridge', () => {
    const pred = new Predictor(island, createMoveState(island, 1.95, 0));
    pred.createInput(input(BTN.forward), OPTS);pred.renderOffset.x=.4;
    expect(pred.renderPosition().x).toBeLessThanOrEqual(2);
  });

  it('keeps a full second of unacknowledged high-refresh inputs for exact replay', () => {
    const start=createMoveState(island,-10,0), pred=new Predictor(island,start), server=copy(start);
    const sent: PlayerInput[]=[];
    for(let i=0;i<240;i++)sent.push(pred.createInput(input(i<120?BTN.right:0,1/240),OPTS));
    for(const inp of sent.slice(0,20))stepMove(island,server,inp,OPTS);
    const before=copy(pred.state);pred.reconcile({ack:sent[19].seq,move:server} as SelfSnap,OPTS);
    expect(pred.pendingCount).toBe(220);expect(pred.state.x).toBeCloseTo(before.x,9);expect(pred.lastCorrection).toBeLessThan(1e-8);
  });

  it('preserves airborne momentum and intentional movement off a ledge', () => {
    const air=createMoveState(island,0,0);Object.assign(air,{grounded:false,vx:4,vy:2,airTime:1});
    stepMove(island,air,input(0),OPTS);expect(air.vx).toBeGreaterThan(3);expect(air.x).toBeGreaterThan(0);
    const walk=createMoveState(island,1.9,0);for(let i=0;i<30;i++)stepMove(island,walk,input(BTN.right),OPTS);
    expect(walk.x).toBeGreaterThan(2);expect(walk.grounded).toBe(false);
  });
});
