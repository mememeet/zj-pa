// The event entry uses the platform identity. The HTTP entry verifies its own session.
const tcb = require("@cloudbase/node-sdk");
const { createService, PublicError } = require("./service");
const { secretBox, completion } = require("./provider");
const { storageLink } = require("./storage-link");
const { callerIdentity } = require("./identity");
const environment = process.env.TCB_ENV || process.env.SCF_NAMESPACE;
function serverApp() {
  return tcb.init({
    env: environment,
    secretId: process.env.TENCENTCLOUD_SECRETID,
    secretKey: process.env.TENCENTCLOUD_SECRETKEY,
    sessionToken: process.env.TENCENTCLOUD_SESSIONTOKEN,
  });
}
function storageApp() {
  return tcb.init({
    env: environment,
    accessKey: process.env.SOULMATE_STORAGE_APIKEY,
  });
}
let service, wake;
async function rpc(owner, op, arg, requestId = null) {
  const result = await serverApp().rdb().rpc("soulmate_web_call", {
    owner_key: owner,
    op,
    arg,
    request_key: requestId,
  });
  if (result.error) {
    if (result.error.code === "P0001") throw new PublicError(result.error.message);
    throw Error("database operation failed");
  }
  if (result.data?._soulmate_error) throw new PublicError(result.data._soulmate_error);
  return result.data;
}
function getService() {
  if (service) return service;
  const { createWake, scfInvoker } = require("./cloud-wake");
  let invoke;
  wake = createWake({
    key: process.env.SOULMATE_ENCRYPTION_KEY,
    rpc,
    invoke: (event) => {
      invoke ??= scfInvoker();
      return invoke(event);
    },
  });
  service = createService({
    box: secretBox(process.env.SOULMATE_ENCRYPTION_KEY),
    complete: completion,
    runtime: () => import("./agent-runtime.mjs"),
    rpc,
    wake: async (owner) => {
      try {
        await wake.owner(owner);
      } catch {
        console.warn("soulmate_wake_deferred");
      }
    },
    defaultConnection: () => {
      const value = process.env.SOULMATE_DEFAULT_CONNECTION;
      return value ? JSON.parse(value) : null;
    },
    async readMaterial(_owner, asset) {
      if (asset.mime !== "text/plain")
        return {
          name: asset.name,
          readable: false,
          notice: "当前执行器仅解析文本正文；图片和PDF请补充文字要点，不能假称已读。",
        };
      const slash = asset.file_id.indexOf("/");
      if (slash < 1 || asset.file_id.startsWith("cloud://"))
        return { readable: false, notice: "请使用新版私有素材上传。" };
      const { data, error } = await storageApp()
        .storage.from(asset.file_id.slice(0, slash))
        .download(asset.file_id.slice(slash + 1));
      if (error || !data) {
        console.warn(
          "soulmate_storage_read_failed",
          typeof error?.status === "number"
            ? error.status
            : typeof error?.code === "string"
              ? error.code
              : "unknown",
        );
        throw new PublicError("素材暂时无法读取。");
      }
      return {
        name: asset.name,
        readable: true,
        text: (await data.text()).slice(0, 20000),
        truncated: asset.size_bytes > 20000,
      };
    },
    async readStorageBuffer(fileId) {
      const slash = fileId.indexOf("/");
      if (slash < 1 || fileId.startsWith("cloud://")) throw new PublicError("证照存储路径无效。");
      const { data, error } = await storageApp()
        .storage.from(fileId.slice(0, slash))
        .download(fileId.slice(slash + 1));
      if (error || !data) throw new PublicError("证照暂时无法读取，请稍后重试。");
      return Buffer.from(await data.arrayBuffer());
    },
    async assetUrl(fileID) {
      const result = await serverApp().getTempFileURL({ fileList: [fileID] });
      const file = result.fileList?.[0];
      if (!file?.tempFileURL) throw new PublicError("素材暂时无法打开，请稍后重试。");
      return file.tempFileURL;
    },
  });
  return service;
}
const { selectPictures, cardPictures } = require("./property-visuals");
const { catalogSigner, catalogLinks } = require("./catalog-photos");
const signPhotos = catalogSigner((fileList, attempt) =>
  attempt === 0
    ? catalogLinks(fileList, (paths) =>
        storageApp().storage.from("property-catalog").createSignedUrls(paths, 3600),
      )
    : serverApp().getTempFileURL({ fileList }),
);
async function attachCovers(data) {
  const cards = data?.propertyCards?.items || [];
  const history = (data?.propertyHistory || []).filter(
    (x) => !cards.some((card) => card.focus_id === x.focus_id),
  );
  for (const x of history) {
    x.focusMedia = selectPictures(x.media || [], x.focus_kind).slice(0, 12);
    delete x.media;
  }
  if (data?.propertyHistory) data.propertyHistory = history;
  for (const x of cards) {
    const all = x.media || [];
    const { count, pictures } = cardPictures(x);
    x.photoCount = count;
    x.focusMedia = x.focus_id ? selectPictures(all, x.focus_kind).slice(0, 12) : [];
    x.media = pictures;
    x.cover_file_id = pictures[0]?.preview_file_id || pictures[0]?.file_id;
    x.cover_kind = pictures[0]?.kind;
  }
  await signPhotos([
    ...cards.flatMap((x) => [x, ...x.media, ...x.focusMedia]),
    ...history.flatMap((x) => x.focusMedia),
  ]);
}
exports.sendStream = async (owner, event, onReply) => {
  const data = await getService().dispatch(owner, event, onReply);
  try {
    await wake.pending();
  } catch {
    console.warn("soulmate_wake_deferred");
  }
  await attachCovers(data);
  return data;
};
exports.main = async (event, context) => {
  let stage = "initialize";
  try {
    if (event?.httpMethod && /\/wxpay\/notify\/?$/.test(event.path || "")) {
      return require("./wechat-pay").handleWebhook(event, rpc);
    }
    const current = getService();
    const internal = wake.internal(event);
    if (internal) {
      if (internal.probe && internal.material) {
        const state = await rpc(internal.owner, "state", {
          assistantId: internal.material,
        });
        const asset = state.assets.find((a) => a.file_id);
        if (!asset) throw new PublicError("没有可读取的素材。");
        const slash = asset.file_id.indexOf("/");
        const result = await storageApp()
          .storage.from(asset.file_id.slice(0, slash))
          .download(asset.file_id.slice(slash + 1));
        let role;
        try {
          role = JSON.parse(
            Buffer.from(process.env.SOULMATE_STORAGE_APIKEY.split(".")[1], "base64url"),
          ).role;
        } catch {
          role = "unavailable";
        }
        return {
          data: {
            readable: !!result.data,
            bytes: result.data?.size,
            credentialRole: role,
            error: result.error
              ? {
                  name: result.error.name,
                  status: result.error.status || result.error.statusCode,
                  code: result.error.code,
                  message: String(result.error.message)
                    .replaceAll(process.env.SOULMATE_STORAGE_APIKEY || "__none__", "[redacted]")
                    .replace(/https?:\/\/\S+/g, "[url]"),
                }
              : null,
          },
        };
      }
      if (internal.probe) {
        let asyncWakeAccepted = false,
          asyncError = null;
        try {
          await wake.owner(internal.owner);
          asyncWakeAccepted = true;
        } catch (e) {
          asyncError = typeof e?.code === "string" ? e.code : "unavailable";
        }
        const { PiCloudRuntime } = await import("./agent-runtime.mjs");
        return {
          data: {
            build: require("./build-info.json"),
            node: process.versions.node,
            runtime: new PiCloudRuntime().describe(),
            asyncWakeAccepted,
            asyncError,
          },
        };
      }
      if (internal.owner) await current.agent.drain(internal.owner, "cloud", true);
      await wake.pending();
      return { data: { accepted: true } };
    }
    stage = "identity";
    // The merged SDK context can retain a previous invocation's WX identity in process.env.
    const invocation = tcb.parseContext(context);
    const platform = invocation.environment || invocation.environ || {};
    const uid = callerIdentity(platform);
    stage = "dispatch";
    const data = await current.dispatch(uid, event, undefined, { platform });
    if (["assetIntent", "brokerMaterialIntent"].includes(event.op) && uid.startsWith("wechat:")) {
      const slash = data.cloud_path.indexOf("/");
      const { data: upload, error } = await storageApp()
        .storage.from(data.cloud_path.slice(0, slash))
        .createSignedUploadUrl(data.cloud_path.slice(slash + 1), {
          upsert: false,
        });
      if (error || !upload) throw new PublicError("素材暂时无法上传，请稍后重试。");
      data.upload = {
        fullSignedURL: storageLink(upload.fullSignedURL || upload.signedUrl),
      };
    }
    if (
      (["assetUrl", "brokerMaterialUrl", "opsBrokerMaterial", "opsListingEvidence"].includes(
        event.op,
      ) ||
        (event.op === "sellerMarket" &&
          (event.input?.action === "photo" || event.input?.action === "video"))) &&
      data.bucket &&
      data.path
    ) {
      const { data: link, error } = await storageApp()
        .storage.from(data.bucket)
        .createSignedUrl(data.path, 120);
      if (error || !link) throw new PublicError("素材暂时无法打开，请稍后重试。");
      data.url = storageLink(link.fullSignedURL || link.signedUrl);
      delete data.bucket;
      delete data.path;
    }
    if (event.op === "bootstrap" && data.review?.isolated) data.bridgeTicket = wake.ticket(uid);
    if (
      ["business", "approveProposal", "retryJob", "reviewOperation", "send", "retryRun"].includes(
        event.op,
      )
    ) {
      try {
        await wake.pending();
      } catch {
        console.warn("soulmate_wake_deferred");
      }
    }
    await attachCovers(data);
    if (event.op === "businessRead" && event.input?.channel === "catalog") {
      const result = data.result;
      const items = [
        ...(result.list || []),
        ...(result.pending || []),
        ...(result.similar || []),
        ...(result.media || []),
      ];
      await signPhotos(items);
    }
    return { data };
  } catch (error) {
    if (!(error instanceof PublicError))
      console.warn(
        "soulmate_request_failed",
        stage,
        error?.name || "Error",
        typeof error?.code === "string" ? error.code : "unknown",
      );
    // Never echo event, platform context, model response, headers or credentials.
    return {
      error: {
        message: error instanceof PublicError ? error.message : "暂时无法完成操作，请稍后重试。",
        ...(error instanceof PublicError && error.contactBlockId
          ? { contactBlockId: error.contactBlockId }
          : {}),
      },
    };
  }
};
