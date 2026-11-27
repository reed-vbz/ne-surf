"""NOAA WW3 formatted spectra -> SWAN spectra, preserving frequency/direction energy.

Format/convention: NOAA-EMC/WW3 model/src/ww3_outp.F90 (TO bearings in radians,
frequency-fast array); SWAN user manual Appendix D (NDIR FROM, density per degree).
No bulk-parameter reconstruction and no relocation of station coordinates.
"""
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
import shlex
import numpy as np

@dataclass
class Spectrum:
    station: str
    time: datetime
    lon: float
    lat: float
    depth: float
    frequency: np.ndarray
    direction_from: np.ndarray
    density: np.ndarray  # [frequency,direction], m2/Hz/degree

    def hs(self):
        # Trapezoidal frequency integral over supplied bins, no invented spectral tail.
        widths=direction_widths(self.direction_from)
        return float(4*np.sqrt(np.trapezoid(self.density@widths,self.frequency)))

def direction_widths(degrees):
    a=np.asarray(degrees,float)
    if len(a)<4 or not np.all(np.diff(a)>0) or a[0]<0 or a[-1]>=360:
        raise ValueError('Expected unique sorted full-circle directions')
    gaps=np.diff(np.r_[a,a[0]+360])
    if gaps.max()>2.1*np.median(gaps):raise ValueError('Incomplete directional circle')
    return (gaps+np.roll(gaps,1))/2

def read_ww3(path:Path):
    with path.open() as f:
        header=shlex.split(f.readline())
        if not header or header[0]!='WAVEWATCH III SPECTRA':raise ValueError('Not WW3 spectra')
        nf,nd,npnt=map(int,header[1:4])
        if not (2<=nf<=500 and 4<=nd<=720 and 1<=npnt<=10000):raise ValueError('Invalid spectral dimensions')
        def numbers(count):
            values=[]
            while len(values)<count:
                line=f.readline()
                if not line:raise ValueError('Truncated spectrum')
                values.extend(float(v.replace('D','E')) for v in line.split())
            if len(values)!=count:raise ValueError('Spectral record length mismatch')
            a=np.array(values)
            if not np.isfinite(a).all():raise ValueError('Nonfinite spectrum')
            return a
        freq=numbers(nf)
        if not np.all(np.diff(freq)>0) or freq[0]<=0:raise ValueError('Invalid frequency axis')
        direction=(np.degrees(numbers(nd))+180)%360
        order=np.argsort(direction);direction=direction[order];direction_widths(direction)
        last=None
        for line in f:
            if not line.strip():continue
            time=datetime.strptime(line.strip(),'%Y%m%d %H%M%S').replace(tzinfo=timezone.utc)
            if last is not None and time<=last:raise ValueError('Nonmonotonic valid times')
            last=time
            for _ in range(npnt):
                meta=shlex.split(f.readline())
                if len(meta)!=8:raise ValueError('Invalid station record')
                lat,lon,depth=map(float,meta[1:4]);lon=(lon+180)%360-180
                if not all(np.isfinite([lat,lon,depth])) or not -90<=lat<=90 or depth<=0:raise ValueError('Invalid station location/depth')
                energy=numbers(nf*nd).reshape(nd,nf).T[:,order]*np.pi/180
                if (energy<0).any():raise ValueError('Negative spectral variance')
                yield Spectrum(meta[0].strip(),time,lon,lat,depth,freq,direction,energy)

def write_swan(path:Path,spectra:list[Spectrum]):
    if not spectra:raise ValueError('No boundary spectra')
    first=spectra[0]
    for s in spectra:
        if s.time!=first.time or not np.array_equal(s.frequency,first.frequency) or not np.array_equal(s.direction_from,first.direction_from):
            raise ValueError('Mixed valid time or spectral axes')
        if s.density.shape!=(len(s.frequency),len(s.direction_from)) or not np.isfinite(s.density).all() or (s.density<0).any():
            raise ValueError('Invalid spectral density')
    lines=['SWAN 1','$ WW3 directional variance; stationary native forecast snapshot','LONLAT',str(len(spectra))]
    lines += [f'{s.lon:.8f} {s.lat:.8f}' for s in spectra]
    lines += ['RFREQ',str(len(first.frequency)),*[f'{v:.9g}' for v in first.frequency], 'NDIR',str(len(first.direction_from)),*[f'{v:.9g}' for v in first.direction_from], 'QUANT','1','VaDens','m2/Hz/degr','-99']
    for s in spectra:
        if not s.density.any():lines.append('ZERO');continue
        factor=float(s.density.max()/1000000)
        lines += ['FACTOR',f'{factor:.12e}']
        lines += [' '.join(map(str,row)) for row in np.rint(s.density/factor).astype(int)]
    path.write_text('\n'.join(lines)+'\n')


def main():
    import argparse,hashlib,json
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('source',type=Path);p.add_argument('--time',required=True);p.add_argument('--output',type=Path,required=True)
    a=p.parse_args();target=datetime.fromisoformat(a.time.replace('Z','+00:00'))
    if target.tzinfo is None:raise ValueError('UTC valid time required')
    frames=[s for s in read_ww3(a.source) if s.time==target]
    if not frames:raise ValueError('Requested native forecast time is unavailable')
    if a.output.exists():raise FileExistsError(a.output)
    a.output.parent.mkdir(parents=True,exist_ok=True);write_swan(a.output,frames)
    report={'source_sha256':hashlib.sha256(a.source.read_bytes()).hexdigest(),'valid_time':target.isoformat(),'stations':[{'id':s.station,'lon':s.lon,'lat':s.lat,'hs_integrated_m':s.hs()} for s in frames],'production_ready':False,'reason':'Station spectra do not establish complete model boundary coverage'}
    a.output.with_suffix('.json').write_text(json.dumps(report,indent=2));print(json.dumps(report,indent=2))
if __name__=='__main__':main()
