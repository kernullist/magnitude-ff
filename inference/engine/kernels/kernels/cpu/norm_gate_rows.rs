// norm_gate_rows on CPU (contract and portable body in attention.seismic):
// one work item per row, which normalizes its leading N columns and gates
// every column by sigmoid(gate) when GN == W.

use lib::core::activation;

#[inline(always)]
fn norm_gate_rows<L: Isa, E: Elements>(_l: L, cx: &Context<'_, E>, group: [u64; 3], shared: &mut [u8]) {
    let row = group[0] as usize;
    let width = cx.dim_w() as usize;
    let normed = cx.dim_n() as usize;
    let epsilon = cx.arg_epsilon();
    let buffer = seismic::cpu::tensor::floats(shared, width * 2);
    let (values, gate) = buffer.split_at_mut(width);
    let rows = cx.arg_rows();
    for (column, value) in values.iter_mut().enumerate() {
        *value = rows.get([row, column]);
    }
    if normed > 0 {
        let norm = cx.arg_norm().row([0]);
        let mut squares = 0.0f32;
        for &value in &values[..normed] {
            squares = value.mul_add(value, squares);
        }
        let scale = 1.0 / (squares / normed as f32 + epsilon).sqrt();
        for (value, &weight) in values[..normed].iter_mut().zip(norm) {
            *value = *value * scale * weight;
        }
    }
    if cx.dim_gn() as usize == width {
        let logits = cx.arg_gate();
        for (column, logit) in gate.iter_mut().enumerate() {
            *logit = logits.get([row, column]);
        }
        for (value, &logit) in values.iter_mut().zip(gate.iter()) {
            *value *= activation::sigmoid(logit);
        }
    }
    // SAFETY: each work item writes its own row.
    let mut out = unsafe { cx.result_0().row_mut([row, 0]) };
    for (cell, &value) in out.iter_mut().zip(values.iter()) {
        cell.set(value);
    }
}
