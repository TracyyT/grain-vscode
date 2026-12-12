/**
 * 3×3 rotation matrices, stored column-major (the layout WebGL expects).
 *
 * The flower spins about the world's vertical axis (yaw) and the camera looks
 * down at it from a fixed elevation (pitch):
 *
 *     R = Rx(pitch) · Ry(yaw)
 *
 *     Ry(a) = | cos a   0   sin a |      Rx(b) = | 1    0       0    |
 *             |   0     1     0   |              | 0  cos b  -sin b  |
 *             | -sin a  0   cos a |              | 0  sin b   cos b  |
 *
 * A positive pitch tilts the top of the flower toward the camera (camera on +z),
 * so we see into the bloom.
 */
export type Mat3 = Float32Array;

export function rotationYawPitch(yaw: number, pitch: number, out: Mat3 = new Float32Array(9)): Mat3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cx = Math.cos(pitch), sx = Math.sin(pitch);
  // columns of Rx(pitch) · Ry(yaw)
  out[0] = cy;       out[1] = sx * sy;  out[2] = -cx * sy;
  out[3] = 0;        out[4] = cx;       out[5] = sx;
  out[6] = sy;       out[7] = -sx * cy; out[8] = cx * cy;
  return out;
}

/** out = m · (x, y, z) */
export function transform(m: Mat3, x: number, y: number, z: number, out: number[] | Float64Array, o = 0): void {
  out[o] = m[0] * x + m[3] * y + m[6] * z;
  out[o + 1] = m[1] * x + m[4] * y + m[7] * z;
  out[o + 2] = m[2] * x + m[5] * y + m[8] * z;
}
