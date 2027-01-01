// Shared by the GPU scenes only. Tone-map the light before drawing any
// data overlays. No render targets, LUT texture, or screen-space history.
export const film = `
vec3 acesDisplay(vec3 radiance){
 // Narkowicz's CC0 fit to the ACES film curve, applied in linear light.
 // Keep the colour of a bright surface while rolling off the highlight.
 vec3 x=max(vec3(0.),radiance);
 vec3 rgb=(x*(2.51*x+.03))/(x*(2.43*x+.59)+.14);
 return sqrt(clamp(rgb,0.,1.));
}
vec3 printLight(vec3 paint,float strength){
 // The existing landscape palette is display-referred (approx. gamma 2).
 vec3 c=max(vec3(0.),paint);
 return mix(c,acesDisplay(c*c*1.14),strength);
}
`;

// Dielectric/metal microfacet shading. Roughness is perceptual. The
// visibility term includes the Cook-Torrance cosine denominator.
export const material = `
float fifth(float x){float q=x*x;return q*q*x;}
vec3 directLight(vec3 base,vec3 n,vec3 v,vec3 l,float roughness,float metal,float f0){
 vec3 h=(v+l)*inversesqrt(max(.000001,dot(v+l,v+l)));
 float nl=clamp(dot(n,l),0.,1.);
 float nv=clamp(dot(n,v),.015,1.);
 float nh=clamp(dot(n,h),0.,1.);
 float a=max(.05,roughness*roughness);
 float q=1.-(1.-a*a)*nh*nh;
 float ggx=(a*a)/max(.000001,3.141593*q*q);
 float smith=.5/max(.0001,mix(2.*nv*nl,nv+nl,a));
 vec3 normalF=mix(vec3(f0),base,metal);
 vec3 fresnel=mix(normalF,vec3(1.),fifth(1.-clamp(dot(v,h),0.,1.)));
 vec3 diffuse=base*(1.-metal)*(1.-fresnel)*.31831;
 return nl*(diffuse+fresnel*ggx*smith);
}
`;

// A thin layer of powder over a more absorbing base. Integrate single
// scattering through the layer, with wavelength-dependent attenuation.
// Thickness describes simulated wind crust, never reported snowfall.
export const powderLight = `
vec3 snowScatter(float facing,float grazing,float thickness,float backlit){
 float mu=clamp(.53+.47*facing,.12,1.);
 float path=thickness*(1./mu+1./max(.21,grazing));
 vec3 optical=path*vec3(1.46,.86,.54);
 vec3 transmission=exp(-optical);
 vec3 diffused=(1.-transmission)*vec3(.026,.071,.119)*mu;
 return diffused+transmission*vec3(.061,.12,.15)*backlit;
}
`;

// Single scattering in a height-dependent atmosphere. The air density
// falls exponentially. Integrate from eye to hit analytically so it stays
// coherent while the camera moves, including level rays along a ridge.
export const atmosphere = `
float airAmount(float dz,float eyeZ,float opticalLength){
 float q=clamp(dz*.00068,-4.,4.);
 float average=abs(q)<.003 ? 1.-.5*q : (1.-exp(-q))/q;
 float density=exp(.00068*(680.-clamp(eyeZ,0.,4800.)));
 return 1.-exp(-max(0.,opticalLength)*clamp(average*density,.38,1.42));
}
vec3 airLight(vec3 sky,float alignment,float warm){
 float cosTheta=clamp(alignment,-1.,1.);
 float denom=1.36-1.2*cosTheta;
 float phase=.64/(denom*sqrt(denom));
 vec3 source=mix(vec3(.885,.951,1.),vec3(1.,.712,.413),warm);
 return sky*(.9+.076*cosTheta*cosTheta)+source*(.026+.033*warm)*phase;
}
`;
