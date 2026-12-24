// node compile-worklets.cjs <file…> → JSON { file: [worklet source, …] }, compiled as Metro compiles an iOS release.
// A separate process: jest maps every "react-native…" import to a mock, Babel plugins included.
const path = require('path');
const MOBILE = path.resolve(__dirname, '../../..');
const babel = require('@babel/core');
const out = {};
for (const f of process.argv.slice(2)) {
  const { code } = babel.transformFileSync(path.resolve(MOBILE, f), {
    cwd: MOBILE, root: MOBILE, configFile: false, babelrc: false, presets: [require.resolve('babel-preset-expo')],
    caller: { name: 'metro', platform: 'ios', engine: 'hermes', isDev: false, bundler: 'metro' },
  });
  out[f] = [...code.matchAll(/code:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
}
process.stdout.write(JSON.stringify(out));
