/** Client-side prediction with server reconciliation. Pure logic, no DOM or sockets. */
import type { World } from '../../shared/src/world.ts';
import { stepPlayer, type MoveInput, type PlayerState } from './movement.ts';

export interface PendingInput extends MoveInput {
  seq: number;
}

const MAX_PENDING = 600;

export class Predictor {
  state: PlayerState;
  private seq = 0;
  private pending: PendingInput[] = [];

  constructor(
    private readonly world: World,
    initial: PlayerState,
  ) {
    this.state = initial;
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** Take the server's state as truth and restart input numbering. */
  reset(state: PlayerState): void {
    this.state = state;
    this.seq = 0;
    this.pending = [];
  }

  /** Predict one fixed step locally and remember it until the server acknowledges it. */
  apply(input: MoveInput): PendingInput {
    const cmd: PendingInput = { ...input, seq: ++this.seq };
    this.pending.push(cmd);
    if (this.pending.length > MAX_PENDING) this.pending.shift();
    this.state = stepPlayer(this.state, cmd, this.world);
    return cmd;
  }

  /**
   * Drop acknowledged inputs, replay the rest on top of the server state, and adopt the result
   * only when it differs from the current prediction by more than `tolerance` metres.
   * Returns true when the prediction was corrected.
   */
  reconcile(server: PlayerState, ack: number, tolerance = 0.05): boolean {
    this.pending = this.pending.filter((c) => c.seq > ack);
    let replay = server;
    for (const cmd of this.pending) replay = stepPlayer(replay, cmd, this.world);
    const error = Math.hypot(replay.x - this.state.x, replay.y - this.state.y, replay.z - this.state.z);
    if (error <= tolerance) return false;
    this.state = replay;
    return true;
  }
}
