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
  location.requestForegroundPermissionsAsync.mockClear();
  location.requestBackgroundPermissionsAsync.mockClear();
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
