// norm_gate_rows: each row's leading N columns RMS-normalized and weighted,
// then every column gated by sigmoid(gate) when GN == W, rounded to A. One
// block of 256 threads per row.
#define KERNEL_A SEISMIC_ELEMENT_A
#include "lib/core/activation.cuh"
#include "lib/core/reduce.cuh"
#include "lib/core/functions.cuh"

using element::u64;

extern "C" __global__ void norm_gate_rows(SEISMIC_KERNEL_PARAMS) {
    __shared__ float partials[32];
    const u64 row = blockIdx.x;
    const u64 width = SEISMIC_DIM_W;
    const u64 normed = SEISMIC_DIM_N;
    const bool gated = SEISMIC_DIM_GN == SEISMIC_DIM_W;
    const float epsilon = __uint_as_float((unsigned)SEISMIC_PARAM_EPSILON);
    const element::u8 *rows = SEISMIC_PTR(SEISMIC_BUFFER_ROWS);
    const u64 base = row * SEISMIC_ROWS_STRIDE_0;
    float scale = 1.0f;
    if (normed > 0u) {
        float squares = 0.0f;
        for (u64 c = threadIdx.x; c < normed; c += blockDim.x) {
            const float v = element::at<activation::Act>(rows, base + c * SEISMIC_ROWS_STRIDE_1);
            squares = seismic_fma_rn(v, v, squares);
        }
        scale = rsqrtf(reduce::group_sum(squares, partials) / static_cast<float>(normed) + epsilon);
    }
    const auto out = SEISMIC_RESULT_0_OUT;
    for (u64 c = threadIdx.x; c < width; c += blockDim.x) {
        float value = element::at<activation::Act>(rows, base + c * SEISMIC_ROWS_STRIDE_1);
        if (c < normed) {
            const float *norm = reinterpret_cast<const float *>(SEISMIC_PTR(SEISMIC_BUFFER_NORM));
            value = value * scale * norm[c * SEISMIC_NORM_STRIDE_0];
        }
        if (gated) {
            const element::u8 *gate = SEISMIC_PTR(SEISMIC_BUFFER_GATE);
            value = value * functions::sigmoid(element::at<activation::Act>(
                gate, row * SEISMIC_GATE_STRIDE_0 + c * SEISMIC_GATE_STRIDE_1));
        }
        out.put(row * SEISMIC_RESULT_0_STRIDE_0 + c * SEISMIC_RESULT_0_STRIDE_1, value);
    }
}
