// An EXIF segment with a rotation and a location, for the compression spec
// (TYRE-152, spec D7). Hand-built, so the spec needs no fixture file and no
// image library: big-endian TIFF, IFD0 with Orientation and a GPSInfo
// pointer, then a GPS IFD with GPSLatitudeRef and GPSLatitude.

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

// One 12-byte IFD entry: tag, type, count and a 4-byte value or offset.
function entry(tag: number, type: number, count: number, value: number[]): number[] {
  return [...u16(tag), ...u16(type), ...u32(count), ...value];
}

const SHORT = 3;
const LONG = 4;
const ASCII = 2;
const RATIONAL = 5;

export function exifSegment(opts: {
  orientation: number;
  gpsLatitude: [number, number, number];
}): number[] {
  // Offsets count from the TIFF header's first byte.
  const ifd0At = 8;
  const gpsAt = ifd0At + 2 + 2 * 12 + 4;
  const latitudeAt = gpsAt + 2 + 2 * 12 + 4;
  const tiff = [
    ...[0x4d, 0x4d], // "MM", big-endian
    ...u16(42),
    ...u32(ifd0At),
    ...u16(2),
    ...entry(0x0112, SHORT, 1, [...u16(opts.orientation), 0, 0]),
    ...entry(0x8825, LONG, 1, u32(gpsAt)),
    ...u32(0),
    ...u16(2),
    ...entry(0x0001, ASCII, 2, [0x53, 0, 0, 0]), // "S"
    ...entry(0x0002, RATIONAL, 3, u32(latitudeAt)),
    ...u32(0),
    ...opts.gpsLatitude.flatMap((n) => [...u32(n), ...u32(1)]),
  ];
  const payload = [...[0x45, 0x78, 0x69, 0x66, 0, 0], ...tiff]; // "Exif\0\0"
  return [0xff, 0xe1, ...u16(payload.length + 2), ...payload];
}

// The segment goes straight after the start-of-image marker, where a
// decoder looks for it.
export function spliceAfterSoi(jpeg: number[], segment: number[]): number[] {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error("not a JPEG: no SOI marker");
  return [...jpeg.slice(0, 2), ...segment, ...jpeg.slice(2)];
}
