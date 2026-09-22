"""
Differentiable wave physics shared by the loss function, the teacher and the inference fallback (PyTorch).

  dispersion   ω² = g k tanh(k h)                     → k(h, T) by Newton, c = ω/k, c_g = c · ½(1 + 2kh / sinh 2kh)
  shoaling     H = H0 · √(c_g0 / c_g)                 (energy flux conservation along a ray, no refraction term)
  friction     dE/dt_group = −Cb σ² E / [g² sinh²(kh)]  (JONSWAP, Cb = 0.038 m²/s³)
  breaking     H ≤ γ h, γ = 0.78                      (depth-limited, Miche/McCowan)
  energy balance residual   ∇·(c_g E ĉ) + D_f + D_b   (steady, spectral-mean, ĉ = unit wave direction)
Everything is written with torch ops so the same functions serve as loss terms (autograd) and as the physics teacher
that produces targets when no SWAN output is available.
"""
from __future__ import annotations

import math

import torch

G = 9.81
GAMMA = 0.78
from nesurf.wavefield import C_B


def wavenumber(h: torch.Tensor, T: torch.Tensor, iters: int = 16) -> torch.Tensor:
    """k from ω² = g k tanh(k h) by Newton iteration (vectorised, differentiable)."""
    h = h.clamp_min(0.05); w = 2 * math.pi / T
    k = torch.maximum(w * w / G, w / torch.sqrt(G * h))
    for _ in range(iters):
        th = torch.tanh(k * h); f = G * k * th - w * w; df = G * th + G * k * h * (1 - th * th)
        k = k - f / df
    return k


def phase_speed(h: torch.Tensor, T: torch.Tensor) -> torch.Tensor:
    return (2 * math.pi / T) / wavenumber(h, T)


def group_speed(h: torch.Tensor, T: torch.Tensor) -> torch.Tensor:
    k = wavenumber(h, T); kh = (k * h.clamp_min(0.05)).clamp(1e-6, 10.0)   # sinh(2·kh) overflows float32 past kh ≈ 44 and its gradient goes NaN; at kh = 10 the term is already < 1e-8
    return phase_speed(h, T) * 0.5 * (1 + 2 * kh / torch.sinh(2 * kh))


def shoaling(H0: torch.Tensor, h: torch.Tensor, T: torch.Tensor) -> torch.Tensor:
    cg0 = group_speed(torch.full_like(h, 2000.0), T); cg = group_speed(h, T)
    return H0 * torch.sqrt(cg0 / cg.clamp_min(1e-3))


def breaking_limit(H: torch.Tensor, h: torch.Tensor) -> torch.Tensor:
    return torch.minimum(H, GAMMA * h.clamp_min(0.05))


def dispersion_residual(k: torch.Tensor, h: torch.Tensor, T: torch.Tensor) -> torch.Tensor:
    """(ω² − g k tanh(k h)) / ω²: zero when the predicted wavenumber satisfies the dispersion relation."""
    w2 = (2 * math.pi / T) ** 2
    return (w2 - G * k * torch.tanh(k * h.clamp_min(0.05))) / w2


def bottom_friction_rate(h: torch.Tensor, T: torch.Tensor) -> torch.Tensor:
    kh = (wavenumber(h,T)*h.clamp_min(.05)).clamp(1e-6,20.)
    return C_B*(2*math.pi/T)**2/(G*G*torch.sinh(kh)**2)


def energy_balance_residual(H: torch.Tensor, theta: torch.Tensor, h: torch.Tensor, T: torch.Tensor, water: torch.Tensor, dx: float) -> torch.Tensor:
    """
    Steady wave-action balance residual per cell:  ∇·(c_g E ĉ) + D_friction + D_breaking, normalised by c_g E / dx.
    E = H²/16 (variance), ĉ = (sin θ, cos θ) is the propagation direction (θ = direction TO, radians clockwise from north),
    D_friction = Cb σ² E / [g² sinh²(kh)], D_breaking = c_g E · max(0, 1 − (γ h / H)²) / dx (energy above the breaking limit is lost).
    Gradients use central differences over water cells only (land neighbours are excluded).
    """
    dy, dx = (dx, dx) if isinstance(dx, (float, int)) else dx
    E = (H * H) / 16
    cg = group_speed(h, T)
    fx = cg * E * torch.sin(theta) * water; fy = cg * E * torch.cos(theta) * water
    dfx = torch.zeros_like(fx); dfy = torch.zeros_like(fy)
    dfx[..., 1:-1] = (fx[..., 2:] - fx[..., :-2]) / (2 * dx)
    dfy[..., 1:-1, :] = (fy[..., 2:, :] - fy[..., :-2, :]) / (2 * dy)
    interior = torch.zeros_like(water)
    interior[...,1:-1,1:-1] = water[...,1:-1,1:-1] * water[...,:-2,1:-1] * water[...,2:,1:-1] * water[...,1:-1,:-2] * water[...,1:-1,2:]
    div = dfx + dfy
    d_fric = bottom_friction_rate(h,T) * E
    over = (1 - (GAMMA * h.clamp_min(0.05) / H.clamp_min(1e-3)) ** 2).clamp_min(0)
    d_break = cg * E * over / dx
    scale = (cg * E / dx).clamp_min(1e-6)
    return ((div + d_fric + d_break) / scale) * interior


def snell_direction(theta0: torch.Tensor, h: torch.Tensor, T: torch.Tensor, normal: torch.Tensor) -> torch.Tensor:
    """Refracted direction from Snell's law: sin(θ − n) · c_deep = sin(θ' − n) · c(h). `normal` = up-slope bearing (rad)."""
    c1 = phase_speed(torch.full_like(h, 2000.0), T); c2 = phase_speed(h, T)
    s = (torch.sin(theta0 - normal) * c2 / c1).clamp(-1, 1)
    return normal + torch.asin(s)
