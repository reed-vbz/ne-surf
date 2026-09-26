import type {WavefieldStep} from './wavefield';
/** Never silently carry an old field beyond the native six-hour forecast interval. */
export function nearestWideStep(steps:WavefieldStep[],validTime:string):WavefieldStep|null {
  const target=Date.parse(validTime);if(!Number.isFinite(target)||!steps.length)return null;
  const step=steps.reduce((best,s)=>Math.abs(Date.parse(s.valid_time)-target)<Math.abs(Date.parse(best.valid_time)-target)?s:best);
  return Math.abs(Date.parse(step.valid_time)-target)<=3*3600000?step:null;
}
