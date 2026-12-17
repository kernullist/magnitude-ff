//! `norm_gate_rows` (attention.seismic), the row stage of Raon-1's latent
//! attention: a key row's latent prefix RMS-normalized and weighted, its
//! trailing columns kept, and a grouped output's rows gated by sigmoid, on
//! every native against an F64 host model.

mod common;
mod declared;

use magnitude_kernels::norm_gate_rows;
use seismic::{BackendName, Charges, Device, Element, NativeSpecialization, Tensor};

fn devices() -> Vec<Device> {
    use BackendName::{Cpu, Cuda, Metal, Vulkan};
    seismic_native_tests::first_and_cpu(&[Cuda, Metal], &[Cuda, Metal, Vulkan, Cpu])
}

fn pattern(count: usize, seed: u32, scale: f32) -> Vec<f32> {
    let mut state = seed.wrapping_mul(2_654_435_761).wrapping_add(1);
    (0..count)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            ((state >> 8) as f32 / (1u32 << 24) as f32 * 2.0 - 1.0) * scale
        })
        .collect()
}

fn bf16_bits(value: f32) -> u16 {
    let bits = value.to_bits();
    ((bits + 0x7fff + ((bits >> 16) & 1)) >> 16) as u16
}

fn bf16_value(bits: u16) -> f32 {
    f32::from_bits(u32::from(bits) << 16)
}

/// `values` in `element` (F32 or BF16), and the values it holds.
fn tensor(device: &Device, element: Element, shape: &[u64], values: &[f32]) -> (Tensor, Vec<f32>) {
    let charges = Charges::tally(device);
    let (bytes, held): (Vec<u8>, Vec<f32>) = if element == Element::bf16() {
        let bits: Vec<u16> = values.iter().map(|&v| bf16_bits(v)).collect();
        (
            bits.iter().flat_map(|b| b.to_le_bytes()).collect(),
            bits.iter().map(|&b| bf16_value(b)).collect(),
        )
    } else {
        (values.iter().flat_map(|v| v.to_le_bytes()).collect(), values.to_vec())
    };
    (Tensor::from_host(&charges, element, shape, &bytes).unwrap(), held)
}

fn read(tensor: &Tensor, element: Element) -> Vec<f32> {
    let bytes = tensor.read_to_host().unwrap();
    if element == Element::bf16() {
        bytes
            .chunks_exact(2)
            .map(|b| bf16_value(u16::from_le_bytes([b[0], b[1]])))
            .collect()
    } else {
        bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
    }
}

fn expected(rows: &[f32], norm: &[f32], gate: &[f32], m: usize, w: usize, n: usize, eps: f32) -> Vec<f32> {
    let mut out = vec![0.0f32; m * w];
    for row in 0..m {
        let line = &rows[row * w..(row + 1) * w];
        let scale = if n > 0 {
            let squares: f64 = line[..n].iter().map(|&v| f64::from(v) * f64::from(v)).sum();
            1.0 / (squares / n as f64 + f64::from(eps)).sqrt()
        } else {
            1.0
        };
        for column in 0..w {
            let mut value = f64::from(line[column]);
            if column < n {
                value *= scale * f64::from(norm[column]);
            }
            if !gate.is_empty() {
                value /= 1.0 + (-f64::from(gate[row * w + column])).exp();
            }
            out[row * w + column] = value as f32;
        }
    }
    out
}

#[test]
fn normed_prefixes_and_gated_rows_match_the_host_model() {
    check(devices());
}

/// Vulkan beside the first of CUDA and Metal.
#[test]
fn vulkan_normed_prefixes_and_gated_rows_match_the_host_model() {
    check(seismic_native_tests::first_and_cpu(&[BackendName::Vulkan], &[BackendName::Vulkan]));
}

fn check(devices: Vec<Device>) {
    let eps = 1e-6f32;
    for device in devices {
        let charges = Charges::tally(&device);
        for element in [Element::f32(), Element::bf16()] {
            let kernel = declared::prepared(
                &device,
                &norm_gate_rows::native_entry_with(norm_gate_rows::Elements { A: element }),
                &NativeSpecialization::new(),
            )
            .unwrap();
            // Raon-1's key row (latent 512, tail 64, padding 192), a gated
            // grouped output (40 heads of 128), and a small odd geometry.
            for (m, w, n, gated) in [
                (1usize, 768usize, 512usize, false),
                (5, 768, 512, false),
                (3, 5120, 0, true),
                (7, 37, 20, true),
                (2, 33, 33, false),
            ] {
                let (rows_t, rows) = tensor(&device, element, &[m as u64, w as u64], &pattern(m * w, 7 + w as u32, 3.0));
                let (norm_t, norm) = tensor(&device, Element::f32(), &[n as u64], &pattern(n, 11, 1.5));
                let gate_columns = if gated { w } else { 0 };
                let (gate_t, gate) = tensor(
                    &device,
                    element,
                    &[m as u64, gate_columns as u64],
                    &pattern(m * gate_columns, 13, 4.0),
                );
                let out = kernel
                    .call(
                        &charges,
                        norm_gate_rows::Args { rows: &rows_t, norm: &norm_t, gate: &gate_t, epsilon: eps },
                    )
                    .unwrap()
                    .value;
                let got = read(&out, element);
                let want = expected(&rows, &norm, &gate, m, w, n, eps);
                let tolerance = if element == Element::bf16() { 1e-2 } else { 1e-5 };
                for (index, (&g, &e)) in got.iter().zip(&want).enumerate() {
                    assert!(
                        (g - e).abs() <= tolerance * (1.0 + e.abs()),
                        "{:?} {} m={m} w={w} n={n} gated={gated} [{index}]: {g} vs {e}",
                        device.backend(),
                        element.name(),
                    );
                }
            }
        }
    }
}
