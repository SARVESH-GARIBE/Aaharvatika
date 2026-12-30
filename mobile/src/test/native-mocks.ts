/** Fakes for the native modules the delivery code uses, so it runs in jest without a phone. */
export const location = {
  hasServicesEnabledAsync: jest.fn(async () => true),
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  getBackgroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: true, canAskAgain: true })),
  requestBackgroundPermissionsAsync: jest.fn(async () => ({ granted: true })),
  hasStartedLocationUpdatesAsync: jest.fn(async () => false),
  startLocationUpdatesAsync: jest.fn(async () => undefined),
  stopLocationUpdatesAsync: jest.fn(async () => undefined),
  watchPositionAsync: jest.fn(async () => ({ remove: jest.fn() })),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 18.5074, longitude: 73.8077, accuracy: 12 } })),
  Accuracy: { High: 5, Balanced: 3 },
};

export function resetLocationMocks() {
  location.hasServicesEnabledAsync.mockImplementation(async () => true);
  location.getForegroundPermissionsAsync.mockImplementation(async () => ({ granted: true, canAskAgain: true }));
  location.getBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: true }));
  location.requestForegroundPermissionsAsync.mockImplementation(async () => ({ granted: true, canAskAgain: true }));
  location.requestBackgroundPermissionsAsync.mockImplementation(async () => ({ granted: true }));
  location.hasStartedLocationUpdatesAsync.mockImplementation(async () => false);
  location.startLocationUpdatesAsync.mockClear();
  location.stopLocationUpdatesAsync.mockClear();
  location.watchPositionAsync.mockClear();
}

/** expo-camera: a view whose barcode callback the test can fire, and a permission the test can set. */
export const camera = {
  permission: { granted: true, canAskAgain: true } as { granted: boolean; canAskAgain: boolean },
  request: jest.fn(async () => ({ granted: true })),
  onScan: null as null | ((e: { data: string }) => void),
  /** What CameraView.takePictureAsync answers (a base64 JPEG), for document scanning. */
  takePicture: jest.fn(async (_options?: unknown): Promise<{ base64?: string; uri?: string; width?: number; height?: number } | undefined> => shot("AAAA")),
  scan(data: string) {
    camera.onScan?.({ data });
  },
};
export function resetCameraMocks() {
  camera.permission = { granted: true, canAskAgain: true };
  camera.onScan = null;
  camera.request.mockClear();
  camera.takePicture.mockReset();
  camera.takePicture.mockImplementation(async () => shot("AAAA"));
  manipulator.calls.length = 0;
  manipulator.fail = false;
  photos.clear();
}

/** expo-image-manipulator: shrinks a photo "file" and encodes it. The text each fake file encodes to is set with shot() / asset(). */
export const photos = new Map<string, string>();
export const manipulator = { calls: [] as { uri: string; resize: { width?: number; height?: number } | null; compress: number | null }[], fail: false };
let photoCount = 0;
/** A camera picture: a file of the given size that encodes to `base64`. (`base64` is also returned, as a payment-proof photo wants it.) */
export function shot(base64: string, width = 4000, height = 3000) {
  const uri = `file:///cache/photo-${++photoCount}.jpg`;
  photos.set(uri, base64);
  return { uri, width, height, base64 };
}
/** What the gallery returns when the person picks a photo of the given size. */
export const picked = (base64: string, width = 4000, height = 3000) => ({ canceled: false, assets: [{ uri: shot(base64, width, height).uri, width, height }] });
export const fakeManipulator = {
  ImageManipulator: {
    manipulate(uri: string) {
      const call = { uri, resize: null as { width?: number; height?: number } | null, compress: null as number | null };
      manipulator.calls.push(call);
      const context = {
        resize(size: { width?: number; height?: number }) {
          call.resize = size;
          return context;
        },
        async renderAsync() {
          if (manipulator.fail) throw new Error("cannot decode");
          return {
            width: 1,
            height: 1,
            async saveAsync(options: { compress?: number }) {
              call.compress = options.compress ?? null;
              return { uri, width: 1, height: 1, base64: photos.get(uri) ?? "AAAA" };
            },
          };
        },
      };
      return context;
    },
  },
  SaveFormat: { JPEG: "jpeg", PNG: "png" },
};

/** expo-image-picker: the gallery returns whatever the test sets. */
export const imagePicker = {
  launchImageLibraryAsync: jest.fn(async (_options?: unknown) => ({ canceled: true, assets: null as { base64?: string | null }[] | null })),
};

/** expo-sharing: records what was shared. */
export const sharing = {
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async (_uri: string, _options?: unknown) => undefined),
};

/** expo-file-system: an in-memory cache folder. */
export const files = new Map<string, Uint8Array>();
class FakeFile {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = parts.map((p) => (typeof p === "string" ? p : (p as { uri: string }).uri)).join("/");
  }
  get exists() {
    return files.has(this.uri);
  }
  delete() {
    files.delete(this.uri);
  }
  create() {
    files.set(this.uri, new Uint8Array());
  }
  async write(bytes: Uint8Array) {
    files.set(this.uri, bytes);
  }
}
export const fileSystem = { File: FakeFile, Paths: { cache: { uri: "file:///cache" } } };

/** expo-auth-session's Google provider: a request that is ready, a response the test sets, and a prompt it can watch. */
type GoogleResponse = null | { type: string; params?: { id_token?: string } };
export const googleAuth: {
  response: GoogleResponse;
  promptAsync: jest.Mock;
  useIdTokenAuthRequest: jest.Mock;
} = {
  response: null,
  promptAsync: jest.fn(async () => undefined),
  useIdTokenAuthRequest: jest.fn(() => [{}, googleAuth.response, googleAuth.promptAsync]),
};
