import {it,expect} from 'vitest';
import {nearestWideStep} from './wideWavefield';
import type {WavefieldStep} from './wavefield';
const steps:WavefieldStep[]=[0,6,12].map(hour=>({hour,valid_time:`2026-09-22T${String(hour).padStart(2,'0')}:00:00Z`,file:`f${hour}.png`,hs0_m:2,tp_s:10,dir_from_deg:90,omega:.628,t_max_s:100}));
it('matches the closest six-hour forecast rather than the current wall clock',()=>expect(nearestWideStep(steps,'2026-09-22T04:00:00Z')?.hour).toBe(6));
it('does not render forecasts beyond their time coverage',()=>expect(nearestWideStep(steps,'2026-09-22T16:00:00Z')).toBeNull());
it('rejects missing and invalid time inputs',()=>{expect(nearestWideStep([],'2026-09-22T04:00:00Z')).toBeNull();expect(nearestWideStep(steps,'invalid')).toBeNull();});
