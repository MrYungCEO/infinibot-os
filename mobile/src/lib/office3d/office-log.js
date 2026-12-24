/**
 * What the office was doing, kept on the phone so a crash can be explained
 * afterwards. The step is written before the risky part runs: when the whole
 * app dies there is no later chance. Nothing leaves the device; the last
 * problem is shown in Office options.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export const STEP_KEY = 'infinibot.office.step.v1';
export const PROBLEM_KEY = 'infinibot.office.problem.v1';
/** Steps after which the app may end without anything being wrong. */
const CALM = ['left', 'background'];

export function createOfficeLog({ storage = AsyncStorage, now = () => Date.now(), build = '' } = {}) {
  let last = '';
  const put = (key, value) => { try { storage.setItem(key, JSON.stringify(value))?.catch?.(() => {}); } catch { /* storage full or missing */ } };
  return {
    get last() { return last; },
    step(name) {
      if (name === last) return;
      last = name;
      put(STEP_KEY, { step: name, at: now(), build });
    },
    /** An error the app survived. */
    problem(error, step = last) {
      const p = { step, error: String(error?.message || error || 'Unknown error').slice(0, 400), stack: String(error?.stack || '').split('\n').slice(0, 6).join('\n').slice(0, 900), at: now(), build };
      put(PROBLEM_KEY, p);
      return p;
    },
    /** Call when the office opens: was the previous visit cut short? → the last problem, or null. */
    async open() {
      const first = !last; // later visits in the same run are no evidence of a crash
      const read = async (k) => { try { return JSON.parse((await storage.getItem(k)) || 'null'); } catch { return null; } };
      const [prev, old] = await Promise.all([read(STEP_KEY), read(PROBLEM_KEY)]);
      if (!prev || CALM.includes(prev.step) || !first) return old;
      // It ended on an error screen: that error says more than "closed".
      if (old && old.at >= prev.at) return old;
      const p = { step: prev.step, error: 'The app closed during this step.', stack: '', at: prev.at, build: prev.build };
      put(PROBLEM_KEY, p);
      return p;
    },
    clear() { try { storage.removeItem(PROBLEM_KEY)?.catch?.(() => {}); } catch { /* nothing kept */ } },
  };
}

let shared = null;
export function officeLog() {
  if (!shared) {
    let build = '';
    try {
      // eslint-disable-next-line global-require
      const C = require('expo-constants').default;
      build = [C?.expoConfig?.version, C?.platform?.ios?.buildNumber || C?.platform?.android?.versionCode].filter(Boolean).join(' build ');
    } catch { /* unknown build */ }
    shared = createOfficeLog({ build });
  }
  return shared;
}

/** "Moving the joystick, 22 Dec 23:10" for the options sheet. */
const STEP_TEXT = { open: 'Opening the office', build: 'Building the office', overview: 'Looking at the whole office', walk: 'Starting to walk', stick: 'Moving the joystick', walking: 'Walking', follow: 'Following someone', pick: 'Tapping something' };
export const stepText = (s) => STEP_TEXT[s] || s || 'Unknown step';
