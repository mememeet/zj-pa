type CloudModule = {
  watchChanges: typeof import("./cloud-http").watchChanges;
  invoke: typeof import("./cloud-http").invoke;
  uploadObject: typeof import("./cloud-http").uploadObject;
  transcribe: typeof import("./cloud-http").transcribe;
};

declare function require(id: string): unknown;

// The CloudBase SDK is about 1MB. Loading it from a subpackage keeps the main package under WeChat's 2MB limit.
export function loadCloud() {
  return (require as typeof require & { async(id: string): Promise<CloudModule> }).async(
    "../pkg-net/cloud-http.js",
  );
}
