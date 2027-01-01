import type { ControlInput, FsdProfile } from '../types';
import {
  clamp,
  type DecisionOutput,
  type EgoState,
  type Fsd4ExtendedContext,
} from './types';

/**
 * Control subsystem:
 * - Exponentially smoothed steering with profile, grip & emergency response tuning
 * - Mild compensation for damaged front-wheel alignment pull
 * - Jerk-limited PI-style speed tracking for silky throttle and brake transitions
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
    profile: FsdProfile,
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

    const profThrottleCap = profile === 'chill' ? 0.54 : profile === 'hurry' ? 0.84 : 0.68;
    const profThrottleJerk = profile === 'chill' ? 0.95 : profile === 'hurry' ? 2.1 : 1.35;
    const profBrakeJerk = profile === 'chill' ? 1.65 : profile === 'hurry' ? 3.2 : 2.35;
    const profSteerScale = profile === 'chill' ? 0.86 : profile === 'hurry' ? 1.12 : 1.0;

    // 3. Steering with damage pull compensation & grip-aware smoothing
    let dmgComp = 0;
    if (ext) {
      // physics.ts adds dmgPull = (wheels[1] - wheels[0]) * 0.045 to targetSteer = -ctrl.steer * maxSteer + dmgPull
      dmgComp = clamp((ext.wheelDamageFR - ext.wheelDamageFL) * 0.075, -0.09, 0.09);
    }
    const desiredSteer = clamp(decision.targetSteer + dmgComp, -1, 1);
    const isUrgent = decision.intent === 'evading' || decision.emergencyBrakeStrength > 0.68;
    const smoothRate = (isUrgent ? 8.8 : isMotorway ? 7.2 : 7.4) * profSteerScale;
    const rawSteer = this.prevSteer + (desiredSteer - this.prevSteer) * (1 - Math.exp(-smoothRate * dt));
    // Hard steering rate limiter prevents snappy jerks at highway speed
    const maxSteerStep =
      (isUrgent ? 2.2 : clamp(1.75 - ego.speed * 0.032, 0.68, 1.65) * profSteerScale) * dt;
    const steer = this.prevSteer + clamp(rawSteer - this.prevSteer, -maxSteerStep, maxSteerStep);

    // 4. Longitudinal speed tracking (calm, progressive throttle / brake)
    let throttle = 0;
    let brake = 0;
    let handbrake = false;

    const maxThrottle = clamp(
      gripTrust < 0.62 ? Math.min(0.52, profThrottleCap) : ext && !ext.tcEnabled ? Math.min(0.62, profThrottleCap) : profThrottleCap,
      0.38,
      0.86
    );

    if (decision.requestBrake) {
      this.speedIntegral = 0;
      brake = clamp(decision.emergencyBrakeStrength, 0.12, 0.94);
      throttle = 0;
    } else {
      const err = decision.targetSpeedMs - ego.vLong;
      // Anti-windup integral term keeps cruise speed tight without surging
      if (Math.abs(err) < 5) {
        this.speedIntegral = clamp(this.speedIntegral + err * dt, -2.2, 2.2);
      } else {
        this.speedIntegral *= 0.9;
      }

      if (err > 1.0) {
        throttle = clamp(err * 0.085 + this.speedIntegral * 0.035 + 0.12, 0.12, maxThrottle);
        brake = 0;
      } else if (err < -2.4) {
        brake = clamp((-err - 2.4) * 0.055, 0.08, 0.52);
        throttle = 0;
      } else {
        throttle = clamp(0.14 + err * 0.055 + this.speedIntegral * 0.025, 0, 0.36);
        brake = 0;
      }
    }

    // 5. CRITICAL REVERSE-SAFETY GUARD:
    // In auto-gearbox mode, physics.ts engages REVERSE whenever ctrl.brake > 0.1 && vLong < 2.2.
    // Apply handbrake IMMEDIATELY across the full low-speed band so the car comes to a dead stop (never coasts into cars!).
    const manualGearbox = ext !== null && ext.manualGearbox;
    if (!manualGearbox && brake > 0.08 && ego.vLong < 2.2) {
      this.reverseGuardActive = true;
      brake = 0;
      throttle = 0;
      handbrake = true;
    }

    // Smooth exponential filter + hard jerk limit on throttle/brake (relax brake jerk for AEB emergencies)
    const throttSlew = 1 - Math.exp(-(4.2 * profSteerScale) * dt);
    const brakeSlew = 1 - Math.exp(-(isUrgent ? 8.2 : 4.8 * profSteerScale) * dt);
    let smoothThrottle = this.prevThrottle + (throttle - this.prevThrottle) * throttSlew;
    let smoothBrake = handbrake ? 0 : this.prevBrake + (brake - this.prevBrake) * brakeSlew;

    const maxThrottStep = profThrottleJerk * dt;
    smoothThrottle = this.prevThrottle + clamp(smoothThrottle - this.prevThrottle, -maxThrottStep * 1.4, maxThrottStep);

    if (!handbrake) {
      const effBrakeJerk = isUrgent ? 6.5 : profBrakeJerk;
      const maxBrakeStep = effBrakeJerk * dt;
      smoothBrake = this.prevBrake + clamp(smoothBrake - this.prevBrake, -maxBrakeStep * 1.35, maxBrakeStep);
    }

    // Final hard safety clamps
    throttle = clamp(smoothThrottle, 0, 1);
    brake = clamp(smoothBrake, 0, 1);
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
