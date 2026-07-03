const fs = require("fs");
const path = require("path");

const uploadRoot = process.env.SG_DATA_DIR
  ? path.join(process.env.SG_DATA_DIR, "uploads")
  : path.resolve(__dirname, "../../uploads");
const policyRoot = path.join(uploadRoot, "policies");
const metaFile = path.join(policyRoot, "nda-policy.json");
const defaultTitle = "云智天枢远程调阅系统授权用户同意条款";
const defaultRevision = "yunzhi-policy-20260428";
const bundledDocument = path.resolve(__dirname, "../assets/default-nda-policy.docx");
const defaultText = `云智天枢远程调阅系统授权用户同意条款

在使用我方软件调阅、查看监控视频及相关数据前，请您仔细阅读以下条款。您点击“确认”或实际使用本软件调阅视频，即视为已充分阅读、理解并自愿接受本条款全部内容，并承诺严格遵守。

一、使用与授权范围

1. 您仅可在授权期限、授权区域、授权用途内，通过我方授权调阅对应监控视频、录像、截图及相关数据。
2. 授权完成后严禁转借、共享、泄露给任何第三方。
3. 仅限在我方完成检查后的设备上使用，不得使用未经许可的设备、工具登录或调阅。

二、保密及禁止行为

您承诺在使用过程中严格遵守保密义务，不得实施以下行为：

1. 不得对监控画面进行截图、拍照、录屏、下载、存储、导出、转发、打印；
2. 不得向任何无关人员展示、泄露、传播监控内容、点位信息、系统信息及视频数据；
3. 不得破解、篡改、反编译、绕过权限或违规操作本软件及监控系统；
4. 不得伪造、剪辑、删改监控视频，不得利用视频信息侵犯他人隐私、名誉及合法权益；
5. 不得将调阅的视频及信息用于授权用途以外的任何场景，包括但不限于纠纷传播、商业使用、网络发布等。

三、责任与违约

1. 因您违规操作、擅自泄露或传播监控信息所造成的一切法律责任、经济损失、名誉损害，均由您自行承担。
2. 我方有权在您违反本条款时，立即暂停或关闭您的调阅权限，并保留追究相应责任的权利。
3. 如因您的行为给我方或第三方造成损失，我方有权依法要求赔偿。

四、其他

1. 我方对监控数据及软件系统享有全部合法权利，仅为您提供调阅服务，不承担因您个人违规使用产生的任何后果。
2. 本条款自您点击“同意”之日起生效，直至您的调阅权限终止。`;

fs.mkdirSync(policyRoot, { recursive: true });

function toPublicPath(value = "") {
  if (!value) return value;
  const normalized = value.replace(/\\/g, "/");
  const marker = "/uploads/";
  const idx = normalized.lastIndexOf(marker);
  if (idx >= 0) return normalized.slice(idx);
  return normalized;
}

function ensureDefaultDocument() {
  if (!fs.existsSync(bundledDocument)) return null;
  const target = path.join(policyRoot, "default-nda-policy.docx");
  if (!fs.existsSync(target)) {
    fs.copyFileSync(bundledDocument, target);
  }
  return target;
}

function inferDocumentType(filePath = "") {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".doc") return "doc";
  return "";
}

function needsDefaultPolicyMigration(parsed) {
  if (parsed?.source_revision === defaultRevision) return false;
  const title = String(parsed?.title || "");
  const text = String(parsed?.text || "");
  return !parsed?.updated_at || title.includes("ScreenGuard") || text.includes("ScreenGuard 保密承诺");
}

function withDefaultDocument(meta) {
  if (meta.document_path || meta.pdf_path) return meta;
  const documentPath = ensureDefaultDocument();
  return {
    ...meta,
    document_path: documentPath,
    document_type: inferDocumentType(documentPath)
  };
}

function loadMeta() {
  if (!fs.existsSync(metaFile)) {
    const initial = withDefaultDocument({
      title: defaultTitle,
      text: defaultText,
      pdf_path: null,
      document_path: null,
      document_type: null,
      updated_at: null,
      updated_by: null,
      version: 1,
      source_revision: defaultRevision
    });
    fs.writeFileSync(metaFile, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }
  try {
    const raw = fs.readFileSync(metaFile, "utf8");
    const parsed = JSON.parse(raw);
    if (needsDefaultPolicyMigration(parsed)) {
      const migrated = withDefaultDocument({
        ...parsed,
        title: defaultTitle,
        text: defaultText,
        pdf_path: parsed.pdf_path || null,
        document_path: parsed.document_path || null,
        document_type: parsed.document_type || null,
        updated_at: new Date().toISOString(),
        updated_by: "bundled-default",
        version: Number(parsed.version || 1) + 1,
        source_revision: defaultRevision
      });
      saveMeta(migrated);
      return migrated;
    }
    return {
      title: parsed.title || defaultTitle,
      text: parsed.text || defaultText,
      pdf_path: parsed.pdf_path || null,
      document_path: parsed.document_path || parsed.pdf_path || null,
      document_type: parsed.document_type || inferDocumentType(parsed.document_path || parsed.pdf_path),
      updated_at: parsed.updated_at || null,
      updated_by: parsed.updated_by || null,
      version: Number(parsed.version || 1),
      source_revision: parsed.source_revision || null
    };
  } catch (_error) {
    return withDefaultDocument({
      title: defaultTitle,
      text: defaultText,
      pdf_path: null,
      document_path: null,
      document_type: null,
      updated_at: null,
      updated_by: null,
      version: 1,
      source_revision: defaultRevision
    });
  }
}

function saveMeta(meta) {
  fs.writeFileSync(metaFile, JSON.stringify(meta, null, 2), "utf8");
}

function getPublicPolicy() {
  const meta = loadMeta();
  const documentPath = meta.document_path || meta.pdf_path;
  return {
    title: meta.title,
    text: meta.text,
    pdf_url: toPublicPath(meta.pdf_path),
    document_url: toPublicPath(documentPath),
    document_type: meta.document_type || inferDocumentType(documentPath),
    updated_at: meta.updated_at,
    version: meta.version
  };
}

function getAdminPolicy() {
  const meta = loadMeta();
  return {
    ...getPublicPolicy(),
    updated_by: meta.updated_by
  };
}

function updatePolicy({ title, text, documentPath, updatedBy }) {
  const old = loadMeta();
  const nextDocumentPath = documentPath || old.document_path || old.pdf_path;
  const next = {
    ...old,
    title: title || old.title,
    text: text || old.text,
    pdf_path: inferDocumentType(nextDocumentPath) === "pdf" ? nextDocumentPath : old.pdf_path,
    document_path: nextDocumentPath,
    document_type: inferDocumentType(nextDocumentPath),
    updated_at: new Date().toISOString(),
    updated_by: updatedBy || "admin",
    version: Number(old.version || 1) + 1,
    source_revision: documentPath ? null : old.source_revision
  };
  saveMeta(next);
  return getAdminPolicy();
}

module.exports = {
  policyRoot,
  getPublicPolicy,
  getAdminPolicy,
  updatePolicy
};
