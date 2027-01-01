import type { ControlInput } from '../types';
import {
  clamp,
  type DecisionOutput,
  type EgoState,
  type Fsd4ExtendedContext,
} from './types';

/**
 * Control subsystem:
 * - Exponentially smoothed steering with grip & emergency response tuning
 * - Mild compensation for damaged front-wheel alignment pull
 * - Smooth PI-style speed tracking for throttle and brake
 * - CRITICAL reverse-safety guard matching physics.ts:
 *   In auto-gearbox mode, ctrl.brake > 0.1 while vLong < 2.2 engages REVERSE.
 *   When FSD wants to hold/stop (NOT reverse), we release brake below 0.08 and apply handbrake.
 */
export class Fsd4Control {
  public prevSteer = 0;
  public prevThrottle = 0;
  public prevBrake = 0;
  public reverseGuardActive = false;
  private speedIntegral = 0;

  public reset() {
    this.prevSteer = 0;
    this.prevThrottle = 0;
    this.prevBrake = 0;
    this.speedIntegral = 0;
    this.reverseGuardActive = false;
  }

  public compute(
    dt: number,
    ego: EgoState,
    decision: DecisionOutput,
    isMotorway: boolean,
    gripTrust: number,
    ext: Fsd4ExtendedContext | null,
    out: ControlInput
  ): ControlInput {
    this.reverseGuardActive = false;

    if (ego.engineStalled || ego.flipped) {
      this.prevSteer = 0;
      this.prevThrottle = 0;
      this.prevBrake = 0;
      this.speedIntegral = 0;
      this.reverseGuardActive = true;
      out.throttle = 0;
      out.brake = 0;
      out.steer = 0;
      out.handbrake = true;
      return out;
    }

    // 1. Deliberate reverse recovery
    if (decision.reversing) {
      const steer = clamp(decision.reverseSteer, -1, 1);
      this.prevSteer = steer;
      this.prevThrottle = 0;
      this.prevBrake = 0.72;
      this.speedIntegral = 0;
      const manualReverse = ext !== null && ext.manualGearbox && ext.gearIdx === -1;
      out.throttle = manualReverse ? 0.65 : 0;
      out.brake = manualReverse ? 0 : 0.72;
      out.steer = steer;
      out.handbrake = false;
      return out;
    }

    // 2. Stationary hold (never trigger unintended reverse!)
    if (decision.holdStationary) {
      this.prevThrottle = 0;
      this.prevBrake = 0;
      this.speedIntegral = 0;
      this.reverseGuardActive = true;
      out.throttle = 0;
      out.brake = 0;
      out.steer = clamp(this.prevSteer * 0.9, -1, 1);
      out.handbrake = true;
      return out;
    }

    // 3. Steering with damage pull compensation & grip-aware smoothing
    let dmgComp = 0;
    if (ext) {
      // physics.ts adds dmgPull = (wheels[1] - wheels[0]) * 0.045 to targetSteer = -ctrl.steer * maxSteer + dmgPull
      dmgComp = clamp((ext.wheelDamageFR - ext.wheelDamageFL) * 0.075, -0.09, 0.09);
    }
    const desiredSteer = clamp(decision.targetSteer + dmgComp, -1, 1);
    const isUrgent = decision.intent === 'evading' || decision.requestBrake;
    const smoothRate = isUrgent ? 9.5 : isMotorway ? 6.4 : 7.8;
    const steer = this.prevSteer + (desiredSteer - this.prevSteer) * (1 - Math.exp(-smoothRate * dt));

    // 4. Longitudinal speed tracking (throttle / brake)
    let throttle = 0;
    let brake = 0;
    let handbrake = false;

    const maxThrottle = clamp(
      gripTrust < 0.62 ? 0.62 : ext && !ext.tcEnabled ? 0.78 : 0.92,
      0.45,
      0.94
    );

    if (decision.requestBrake) {
      this.speedIntegral = 0;
      brake = clamp(decision.emergencyBrakeStrength, 0.14, 0.96);
      throttle = 0;
    } else {
      const err = decision.targetSpeedMs - ego.vLong;
      // Anti-windup integral term keeps cruise speed tight on hills / damaged engine
      if (Math.abs(err) < 6) {
        this.speedIntegral = clamp(this.speedIntegral + err * dt, -3.0, 3.0);
      } else {
        this.speedIntegral *= 0.9;
      }

      if (err > 0.8) {
        throttle = clamp(err * 0.14 + this.speedIntegral * 0.05 + 0.20, 0.16, maxThrottle);
        brake = 0;
      } else if (err < -2.6) {
        brake = clamp((-err - 2.6) * 0.085, 0.10, 0.70);
        throttle = 0;
      } else {
        throttle = clamp(0.18 + err * 0.08 + this.speedIntegral * 0.03, 0, 0.50);
        brake = 0;
      }
    }

    // 5. CRITICAL REVERSE-SAFETY GUARD:
    // In auto-gearbox mode, physics.ts engages REVERSE whenever ctrl.brake > 0.1 && vLong < 2.2.
    const manualGearbox = ext !== null && ext.manualGearbox;
    if (!manualGearbox && brake > 0.08 && ego.vLong < 2.2) {
      this.reverseGuardActive = true;
      brake = 0;
      throttle = 0;
      handbrake = ego.vLong < 1.1;
    }

    // Gentle output slew limit on throttle/brake to prevent jerky weight transfer
    const throttSlew = 1 - Math.exp(-8.5 * dt);
    const brakeSlew = 1 - Math.exp(-(isUrgent ? 14 : 9.5) * dt);
    throttle = this.prevThrottle + (throttle - this.prevThrottle) * throttSlew;
    brake = handbrake ? 0 : this.prevBrake + (brake - this.prevBrake) * brakeSlew;

    // Final hard safety clamps
    throttle = clamp(throttle, 0, 1);
    brake = clamp(brake, 0, 1);
    const finalSteer = clamp(steer, -1, 1);

    this.prevSteer = finalSteer;
    this.prevThrottle = throttle;
    this.prevBrake = brake;

    out.throttle = throttle;
    out.brake = brake;
    out.steer = finalSteer;
    out.handbrake = handbrake;
    return out;
  }
}
