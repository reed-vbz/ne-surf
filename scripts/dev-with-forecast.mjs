// Start the local preview, its forecast updater and its radar updater together. No server restart is needed for data updates.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
const root=process.cwd();
const python=resolve(root,'workers/.venv/bin/python');
const updater=existsSync(python)?spawn(python,['-u','-m','nesurf.refresh_forecast','--watch'],{cwd:resolve(root,'workers'),stdio:'inherit'}):null;
if(!updater)process.stderr.write('Forecast updater unavailable: workers/.venv/bin/python is missing. Cached data will show its age.\n');
updater?.on('error',error=>process.stderr.write(`Forecast updater could not start: ${error.message}\n`));
// the radar overlay's frames (NOAA MRMS every 2 minutes): its own loop, so the forecast's longer builds never hold it up
const radar=existsSync(python)?spawn(python,['-u','-m','nesurf.fetch_radar','--watch'],{cwd:resolve(root,'workers'),stdio:'inherit'}):null;
radar?.on('error',error=>process.stderr.write(`Radar updater could not start: ${error.message}\n`));
const preview=spawn(process.execPath,[resolve(root,'node_modules/next/dist/bin/next'),'dev',...process.argv.slice(2)],{cwd:root,stdio:'inherit'});
let closing=false;
function close(signal='SIGTERM') {
  if(closing)return;closing=true;
  // Only children started by this launcher receive shutdown signals.
  preview.kill(signal);updater?.kill(signal);radar?.kill(signal);
}
process.on('SIGINT',()=>close('SIGINT'));process.on('SIGTERM',()=>close());
preview.on('error',error=>{process.stderr.write(`${error.message}\n`);close();process.exitCode=1;});
preview.on('exit',code=>{close();process.exitCode=code??0;});
