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
  takePicture: jest.fn(async (_options?: unknown): Promise<{ base64?: string } | undefined> => ({ base64: "AAAA" })),
  scan(data: string) {
    camera.onScan?.({ data });
  },
};
export function resetCameraMocks() {
  camera.permission = { granted: true, canAskAgain: true };
  camera.onScan = null;
  camera.request.mockClear();
  camera.takePicture.mockReset();
  camera.takePicture.mockImplementation(async () => ({ base64: "AAAA" }));
}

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
