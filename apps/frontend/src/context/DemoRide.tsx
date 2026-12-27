import * as React from 'react';
import { getPowerToSpeedMap } from '@dundring/utils';
import * as db from '../db';
import { routeNameToWaypoint } from '../gps';
import { Workout } from '../types';
import { wattFromFtpPercent } from '../utils/general';
import { distanceToCoordinates } from '../utils/gps';
import { useActiveWorkout } from './ActiveWorkoutContext';
import { useData } from './DataContext';
import { useHeartRateMonitor } from './HeartRateContext';
import { useMockSettings } from './MockContext';
import { useSmartTrainer } from './SmartTrainerContext';

declare global {
  interface Window {
    seedDemoRide: () => Promise<void>;
  }
}

// A realistic ride for screenshots and demos, with mocked devices only. In
// `yarn mock`, run `seedDemoRide()` in the browser console: it replaces the
// current session with 30 minutes of a threshold workout, three minutes into
// the second interval, and keeps riding from there.

const demoWorkout: Workout = {
  id: 'demo-4x8-threshold',
  name: '4 × 8 min threshold',
  parts: [
    { type: 'steady', duration: 600, targetPower: 55 },
    { type: 'steady', duration: 180, targetPower: 75 },
    { type: 'steady', duration: 120, targetPower: 50 },
    ...Array.from({ length: 4 }, () => [
      { type: 'steady' as const, duration: 480, targetPower: 100 },
      { type: 'steady' as const, duration: 240, targetPower: 55 },
    ]).flat(),
    { type: 'steady', duration: 600, targetPower: 45 },
  ],
};

/** The second interval. */
const demoPart = 5;
/** How far into it the ride starts, in seconds. */
const demoPartElapsed = 170;

/** The heart rate a rider settles at for a power, roughly. */
const steadyHeartRate = (power: number) => 85 + 0.34 * power;

const around = (value: number, spread: number) =>
  value + (Math.random() - 0.5) * 2 * spread;

/** Every second of the ride so far, as the trainer would have recorded it. */
const demoDatapoints = (ftp: number, route: db.WorkoutState['route']) => {
  const powerToSpeed = getPowerToSpeedMap(80);
  const waypoints = routeNameToWaypoint(route);
  const parts = demoWorkout.parts.slice(0, demoPart + 1);
  const seconds =
    parts.slice(0, -1).reduce((sum, part) => sum + part.duration, 0) +
    demoPartElapsed;
  const start = Date.now() - seconds * 1000;

  const points: Omit<db.WorkoutDataPoint, 'workoutNumber'>[] = [];
  let power = wattFromFtpPercent(parts[0].targetPower, ftp) * 0.6;
  let heartRate = 95;
  let distance = 0;
  let elapsed = 0;

  parts.forEach((part, lapNumber) => {
    const target = wattFromFtpPercent(part.targetPower, ftp);
    const duration = lapNumber === demoPart ? demoPartElapsed : part.duration;
    for (let second = 0; second < duration; second++) {
      // ERG brings power to the target within a few seconds, and the rider
      // wobbles a little around it.
      power += (target - power) * 0.35;
      const recorded = Math.round(around(power, 6));
      // Heart rate follows slowly: faster up than down.
      const towards = steadyHeartRate(recorded);
      heartRate += (towards - heartRate) / (towards > heartRate ? 30 : 45);

      const speed = powerToSpeed(recorded);
      distance += speed;
      const position = distanceToCoordinates(waypoints, distance);
      points.push({
        lapNumber,
        timestamp: new Date(start + elapsed * 1000),
        deltaTime: 1000,
        deltaDistance: speed,
        accumulatedDistance: distance,
        tracking: true,
        power: recorded,
        heartRate: Math.round(around(heartRate, 1)),
        cadence: Math.round(around(target > ftp * 0.8 ? 92 : 86, 2)),
        speed,
        position: position
          ? { lat: position.lat, lon: position.lon, deltaDistance: speed }
          : undefined,
      });
      elapsed++;
    }
  });

  return { points, seconds };
};

export const DemoRide = () => {
  const { mocking } = useMockSettings();
  const smartTrainer = useSmartTrainer();
  const heartRateMonitor = useHeartRateMonitor();
  const { setActiveWorkout, changeActivePart, increaseElapsedTime, activeFtp } =
    useActiveWorkout();
  const { start } = useData();

  // NOTE: No dependency list: the console always gets today's contexts.
  React.useEffect(() => {
    if (!mocking) return;

    window.seedDemoRide = async () => {
      await db.clearWorkoutData();
      const state = await db.db.workoutState.orderBy('workoutNumber').last();
      if (!state) return;

      const { points, seconds } = demoDatapoints(activeFtp, state.route);
      await db.db.workoutDataPoint.bulkAdd(
        points.map((point) => ({
          ...point,
          workoutNumber: state.workoutNumber,
        }))
      );
      await db.db.workoutState.update(state.workoutNumber, {
        elapsedTime: seconds * 1000,
        maxHeartRate: Math.max(...points.map((p) => p.heartRate ?? 0)),
      });

      smartTrainer.requestPermission();
      heartRateMonitor.requestPermission();
      window.mockHrTarget = Math.round(steadyHeartRate(activeFtp));

      setActiveWorkout(demoWorkout);
      changeActivePart(demoPart);
      increaseElapsedTime(demoPartElapsed * 1000);

      // WARN: Starting has to wait until the seeded elapsed time has reached
      // the data context, or the clock starts from zero. Changing parts also
      // adds laps (twice in StrictMode), so the lap is set again after.
      await new Promise((resolve) => setTimeout(resolve, 500));
      await db.db.workoutState.update(state.workoutNumber, {
        lapNumber: demoPart,
      });
      start();
    };
  });

  return null;
};
