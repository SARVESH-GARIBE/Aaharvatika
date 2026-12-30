// Native modules that do not exist in jest. Individual tests override these where they need to drive them.
jest.mock("@react-native-async-storage/async-storage", () => require("@react-native-async-storage/async-storage/jest/async-storage-mock"));
jest.mock("expo-location", () => require("./src/test/native-mocks").location);
jest.mock("expo-task-manager", () => ({ defineTask: jest.fn(), isTaskDefined: jest.fn(() => false) }));
jest.mock("expo-network", () => ({ getNetworkStateAsync: jest.fn(async () => ({ isConnected: true, isInternetReachable: true })), addNetworkStateListener: jest.fn(() => ({ remove: jest.fn() })) }));
jest.mock("@maplibre/maplibre-react-native", () => {
  const React = require("react");
  const { View } = require("react-native");
  const Pass = ({ children }) => React.createElement(View, null, children);
  return { Map: ({ children, mapStyle }) => React.createElement(View, { testID: "trip-map", accessibilityHint: mapStyle }, children), Camera: () => null, GeoJSONSource: Pass, Layer: () => null, Marker: Pass };
});

jest.mock("expo-print", () => ({ printAsync: jest.fn(async () => undefined), printToFileAsync: jest.fn(async () => ({ uri: "file:///tmp/x.pdf" })) }));
jest.mock("expo-camera", () => {
  const React = require("react");
  const { View } = require("react-native");
  const { camera } = require("./src/test/native-mocks");
  return {
    CameraView: React.forwardRef(({ onBarcodeScanned }, ref) => {
      camera.onScan = onBarcodeScanned ?? null;
      React.useImperativeHandle(ref, () => ({ takePictureAsync: (options) => camera.takePicture(options) }));
      return React.createElement(View, { testID: "camera-view" });
    }),
    useCameraPermissions: () => [camera.permission, camera.request],
  };
});

// Photos, files and sharing: fakes the tests can drive (see src/test/native-mocks.ts).
jest.mock("expo-image-picker", () => require("./src/test/native-mocks").imagePicker);
jest.mock("expo-image-manipulator", () => require("./src/test/native-mocks").fakeManipulator);
jest.mock("expo-sharing", () => require("./src/test/native-mocks").sharing);
jest.mock("expo-file-system", () => require("./src/test/native-mocks").fileSystem);

// Google sign-in: the request hook and the browser hand-off. Tests drive the response themselves.
jest.mock("expo-web-browser", () => ({ maybeCompleteAuthSession: jest.fn() }));
jest.mock("expo-auth-session/providers/google", () => require("./src/test/native-mocks").googleAuth);
