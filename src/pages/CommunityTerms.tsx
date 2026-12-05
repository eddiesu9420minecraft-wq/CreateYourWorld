// First switch to CYW-CE: the community guidelines must be read and accepted (own, initially unticked checkbox).
// Local features never depend on this: cancelling simply stays in official mode.
import { useEffect, useState } from "react";
import { api, errText, legal, type LegalDoc, type LegalLanguage } from "../api";
import { Button, Modal } from "../components/ui";
import { ErrorNote, LangPicker, LegalDocConsent, useConsents } from "./online";

/** Documents still to accept before CE mode (empty → switch directly). */
export const ceMissing = (lang: LegalLanguage = "zh-TW") => legal.missing(["community"], lang);

export function CommunityTermsModal({ initial, onDone }: { initial: LegalDoc[]; onDone: (switched: boolean) => void }) {
  const [lang, setLang] = useState<LegalLanguage>((initial[0]?.language as LegalLanguage) ?? "zh-TW");
  const [docs, setDocs] = useState<LegalDoc[]>(initial);
  const consents = useConsents(docs, "ce");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { ceMissing(lang).then((d) => { if (d.length) setDocs(d); }).catch((e) => setError(errText(e))); }, [lang]);

  const accept = async () => {
    setBusy(true); setError(null);
    try {
      await legal.accept(consents.inputs, ["community"], "ce");
      await api.setMode("ce");
      onDone(true);
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal wide title="切換到 CYW-CE 社群模式" onClose={() => onDone(false)} footer={<>
      <Button kind="ghost" onClick={() => onDone(false)}>取消，留在官方模式</Button>
      <Button kind="primary" disabled={!consents.all || busy} onClick={accept}>{busy ? "切換中…" : "同意並切換"}</Button>
    </>}>
      <div className="fb-form">
        <div className="muted small">CE 模式會顯示第三方作者發布的社群軟體。第一次切換前，請閱讀並同意社群守則。這不會影響已安裝軟體的啟動、更新與離線使用；取消就會留在官方模式。</div>
        <div className="row"><span className="grow" /><LangPicker value={lang} onChange={setLang} /></div>
        {docs.map((d) => <LegalDocConsent key={`${d.doc}|${d.language}|${d.version}|${d.sha256}`} d={d} checked={consents.isChecked(d)} onToggle={(v) => consents.toggle(d, v)} />)}
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}
