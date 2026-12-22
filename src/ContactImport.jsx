import React, {useState} from 'react';
import {Upload} from 'lucide-react';
import {api} from './api';
import {Button} from './components';

// Importação de contatos (CSV ou vCard) para a base de clientes do tenant.
// Só gerente/KodeX vê esta opção (o servidor também barra os demais papéis).
// A prévia não grava nada; a confirmação grava com origem "importado" e sem
// aceite de campanha.
export default function ContactImport({onImported}) {
  const [content, setContent] = useState('');
  const [format, setFormat] = useState('csv');
  const [fileName, setFileName] = useState('');
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function pick(file) {
    setError(''); setPreview(null); setResult(null);
    if (!file) { setContent(''); setFileName(''); return; }
    setFileName(file.name);
    setFormat(/\.vcf$/i.test(file.name) ? 'vcard' : 'csv');
    setContent(await file.text());
  }

  async function runPreview() {
    setBusy(true); setError('');
    try { setPreview(await api('/customers/import/preview', {content, format})); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  async function confirm() {
    setBusy(true); setError('');
    try {
      const imported = await api('/customers/import', {content, format});
      setResult(imported); setPreview(null);
      if (onImported) await onImported();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }

  const sample = rows => rows.slice(0, 8);
  return (
    <div className="retail-modal-text">
      <p>Importe os contatos do celular ou de uma planilha para a base de clientes. Aceita <b>CSV</b> (colunas nome e telefone/celular/WhatsApp) e <b>vCard (.vcf)</b>. Você confere a prévia antes de gravar, e contato importado <b>não recebe campanha</b> até comprar, conversar ou autorizar.</p>
      <div className="retail-import-actions">
        <label className="button secondary retail-file-button">
          <Upload size={16} aria-hidden="true" /> {fileName ? 'Trocar arquivo' : 'Escolher arquivo CSV ou vCard'}
          <input type="file" accept=".csv,.vcf,text/csv,text/vcard" className="sr-only" aria-label="Arquivo de contatos CSV ou vCard" onChange={e => pick(e.target.files?.[0])} />
        </label>
        <Button type="button" secondary busy={busy} disabled={!content} reason="Escolha o arquivo de contatos para ver a prévia." onClick={runPreview}>Ver prévia</Button>
      </div>
      {fileName && <p className="retail-file-name" role="status">Arquivo selecionado: <b>{fileName}</b></p>}
      {preview && (
        <div role="status">
          <p><b>{preview.counts.valid}</b> contato(s) pronto(s) para importar · <b>{preview.counts.duplicates}</b> duplicado(s) · <b>{preview.counts.invalid}</b> inválido(s), de {preview.counts.total} no arquivo.</p>
          {!!preview.valid.length && <><h3>Serão importados</h3><ul>{sample(preview.valid).map(c => <li key={c.line}>{c.name} · {c.phone}</li>)}</ul></>}
          {!!preview.duplicates.length && <><h3>Duplicados (não entram)</h3><ul>{sample(preview.duplicates).map(c => <li key={c.line}>{c.name} · {c.phone} — {c.reason}</li>)}</ul></>}
          {!!preview.invalid.length && <><h3>Inválidos (não entram)</h3><ul>{sample(preview.invalid).map(c => <li key={c.line}>Linha {c.line}: {c.name || 'sem nome'} · {c.phone || 'sem telefone'} — {c.reason}</li>)}</ul></>}
          <div className="form-actions">
            <Button busy={busy} disabled={!preview.counts.valid} reason="Nenhum contato novo válido para importar." onClick={confirm}>Confirmar importação</Button>
          </div>
        </div>
      )}
      {result && <p role="status"><b>{result.imported}</b> contato(s) importado(s). {result.duplicates} duplicado(s) e {result.invalid} inválido(s) ficaram de fora.</p>}
      {error && <p role="alert" className="error">{error}</p>}
    </div>
  );
}
