// norm_gate_rows: each row's leading N columns RMS-normalized and weighted,
// then every column gated by sigmoid(gate) when GN == W, rounded to A. One
// threadgroup of 256 threads per row.
#define KERNEL_A SEISMIC_ELEMENT_A
#include "lib/core/activation.h"
#include "lib/core/reduce.h"
#include "lib/core/functions.h"

typedef activation::Act activation_element;

kernel void norm_gate_rows(
    device const uchar *rows [[buffer(SEISMIC_BUFFER_ROWS)]],
    device const float *norm [[buffer(SEISMIC_BUFFER_NORM)]],
    device const uchar *gate [[buffer(SEISMIC_BUFFER_GATE)]],
    SEISMIC_RESULT_0_PARAM(result_cells),
    constant ulong *seismic_words [[buffer(SEISMIC_BUFFER_WORDS)]],
    uint2 tg [[threadgroup_position_in_grid]],
    uint thread_index [[thread_index_in_threadgroup]],
    uint sg [[simdgroup_index_in_threadgroup]],
    uint lane [[thread_index_in_simdgroup]]) {
    threadgroup float partials[8];
    const ulong row = ulong(tg.x);
    const ulong width = SEISMIC_DIM_W;
    const ulong normed = SEISMIC_DIM_N;
    const bool gated = SEISMIC_DIM_GN == SEISMIC_DIM_W;
    const float epsilon = as_type<float>(uint(SEISMIC_PARAM_EPSILON));
    const ulong base = row * SEISMIC_ROWS_STRIDE_0;
    float scale = 1.0f;
    if (normed > 0ul) {
        float squares = 0.0f;
        for (ulong c = thread_index; c < normed; c += 256u) {
            const float v = element::at<activation_element>(rows, base + c * SEISMIC_ROWS_STRIDE_1);
            squares = metal::fma(v, v, squares);
        }
        scale = metal::rsqrt(reduce::group_sum<8>(squares, partials, sg, lane) / float(normed) + epsilon);
    }
    const auto out = element::Out<ELEMENT_OF(SEISMIC_RESULT_0)>(result_cells);
    for (ulong c = thread_index; c < width; c += 256u) {
        float value = element::at<activation_element>(rows, base + c * SEISMIC_ROWS_STRIDE_1);
        if (c < normed)
            value = value * scale * norm[c * SEISMIC_NORM_STRIDE_0];
        if (gated)
            value = value * functions::sigmoid(element::at<activation_element>(
                gate, row * SEISMIC_GATE_STRIDE_0 + c * SEISMIC_GATE_STRIDE_1));
        out.put(row * SEISMIC_RESULT_0_STRIDE_0 + c * SEISMIC_RESULT_0_STRIDE_1, value);
    }
}
