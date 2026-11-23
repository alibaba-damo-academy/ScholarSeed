"""Native chapter generation, join completed figures, refine full v1 into v2."""
from __future__ import annotations
import asyncio
import json
from pathlib import Path
import time

from evidence import read, save
from writing_contract import read_request, section_label
from generation_errors import GenerationError, diagnostic
from chapter_plan import compile_plan, cards_plain, TERMINAL
from asset_plan import derive
from manuscript_delta import apply_delta, REFINE_GUIDANCE
from repetition import repetition_notes
from precheck import (precheck, diagnostic_notes, source_hash, TIMEOUT_SECONDS, PARTIAL, TIMEOUT,
                      UNAVAILABLE, SOURCE_PRECHECK_REPORT, SOURCE_PRECHECK_NOTES, SOURCE_PRECHECK_TIMEOUT_KEY)
from writing_contract import digest
from figure_caption import CAPTION_CONTENT_GUIDANCE
from native_document import assemble, extension, figure_files, chapter_frame, complete_chapter
from writing_prompt_guidance import TASK_GUIDANCE, MANUSCRIPT_WRITING_GUIDANCE
from citation_identity import authoring_view, normalize_citations, require_evidence_references
from strategy import policy
from paper_materials import is_quick
from quick import generate as generate_quick
from platform_io import file_lock
from rendering import (active as render_active, FIGURE_RENDERING, FIGURE_REPORT,
                       FIGURE_WAIT_TIMEOUT_KEY, FIGURE_WAIT_TIMEOUT_SECONDS, WAITING_FIGURE_DISPATCH)
from observation import observe as observe_owner, load_context, OBSERVE_TIMEOUT_SECONDS
from bibliography_contract import inspect_bibliography
from templates import LATEX_AUTHORING_GUIDANCE
from manuscript_publication import precompile
from usage import summarize, accumulate, WRITING_STAGES
from abstract_contract import (ABSTRACT_GUIDANCE, ABSTRACT_CHAPTER_GUIDANCE,
                               ABSTRACT_REPAIR_GUIDANCE, inspect_abstracts)
from figure_dependencies import context as figure_context, POLL_SECONDS

PUBLISH_ACTION = (
    'After inspecting v2 and before workflow publish, read host update_plan/get and finish the actual writing step. '
    'Read get again, then start the actual publication step using the new revision. '
    'Call the host tool directly with its declared schema; no saved response file or progress CLI is needed. '
    'Run workflow publish only after publication is in_progress; inspect and deliver the actual file, '
    'then read get and finish that step. Preserve original request arguments for an uncertain retry.'
)

CHAPTER_GUIDANCE = r'''Write the assigned chapter as a raw native continuation: LaTeX for
latex_pdf, Markdown for markdown. The script records its ID and assembles it.

CHAPTER SCOPE AND OPENING
Complete the assigned analytical tasks within the explicit scope and length.
Select relevant supported evidence: the complete card set supplies context, not
a requirement to repeat every fact. Preserve local instructions and confirmed
subsection titles. The last message supplies the
script-written opening: continue after it. Direct children of \section use
\subsection with supplied labels; children of ## use ###. Start with prose when
no subheading is needed. An abstract is prose only; its closing wrapper is scripted.
An unsectioned component has no invented heading. Output contains neither a JSON
wrapper, code fence, repeated opening nor a complete document/template/byline.

LANGUAGE AND EVIDENCE
The packet's output_language governs prose, subheadings and table captions/cells. Standard
technical symbols, terms and proper names may retain their normal form. Use only
supplied citation keys. LaTeX source uses \citep{key} or \citet{key}; Markdown and
DOCX authoring source uses \cite{key}. Keep these identity-bearing tokens until
publication. The publisher renders the requested numeric or author-year labels
and reference entries. Preserve mathematical structure with native math syntax:
LaTeX math in LaTeX source, dollar-delimited math in Markdown and DOCX authoring
source, or unambiguous prose. Keep operators, grouping and upper/lower roles;
escape only literal prose special characters, without JSON-escaping native output.

ASSET OWNERSHIP
asset_contract is the complete local asset permission list, derived from the
confirmed outline. Broader evidence, navigation and other chapters' assets supply
context, not permission to add a table or image here. Empty tables means zero
tables; express comparisons in prose. Otherwise write each listed table exactly
once beneath its specified section/subsection, using its label, dimensions,
allowed evidence and caption meaning. Write native tables, not table JSON.
A chapter-owned asset may appear within that chapter's subsections. An asset
assigned to a specific subsection stays within that subsection; PDF float-page
placement does not change its source ownership.
Figure assets have a different owner: this chapter supplies explanation and
references only (LaTeX: Figure~\ref{fig:F1}, Chinese: 图~\ref{fig:F1}). The figure
branch and assembler supply the image, environment, label and caption together;
the continuation contains no figure wrapper, includegraphics, placeholder or
caption for them. Table references likewise use labels, not guessed print numbers.

''' + '\n' + CAPTION_CONTENT_GUIDANCE + r'''
CONCURRENT HANDOFF
Resolve notation from the outline and prerequisites. Use completed_dependency_sections
when supplied to ground synthesis in the actual body. Author only this chapter's
scope and assets. The request states whether whole-document refinement is scheduled.
Each response must satisfy its contract regardless of that later stage.
'''
CHAPTER_SYSTEM = (TASK_GUIDANCE + '\n' + MANUSCRIPT_WRITING_GUIDANCE + '\n' +
                  CHAPTER_GUIDANCE)

TABLE_AUTHORING_GUIDANCE_LATEX = r'''TABLE AUTHORING CONTRACT
This chapter owns planned tables. Write each one exactly once at its scientifically
appropriate point within its assigned owner and discuss it in surrounding prose.
Use only asset_contract.tables; preserve each table_id, tab: label, comparison
dimensions, allowed citation keys and scientific caption meaning. Render the
caption content in one \caption{...} followed by its \label{tab:T1}; LaTeX supplies
the display number. A legacy numbered caption is rewritten as descriptive content.

Short tables use a table environment with centering and are width-bounded by
\linewidth. Prefer \begin{tabularx}{\linewidth}{...}. A bare tabular containing
only l/c/r columns is forbidden when it has more than three columns or any cell
contains explanations, assumptions, limitations, mechanisms, citations or other
free text. Use >{\raggedright\arraybackslash}X for free-text columns; use a
ragged-right p{Wcm} only for a justified fixed width. If multiple columns contain
free text, make all of them wrapping columns instead of giving only one column
the remaining width. Reserve l/c/r for genuinely short atomic values such as a
year, one number, one symbol, Y/N or a short abbreviation. A yes/no column must
not contain long parenthetical explanations; put qualifications in a wrapping
column or a concise table note instead.

Height matters independently of width: table and tabularx cannot break across
pages. If descriptions make a table too tall for one page, shorten redundant
wording while preserving evidence, or, in a single-column portion, use a standalone longtable with bounded
p{...} columns. In IEEE/ICML/AAAI two-column layouts use table* for full-width
nonbreaking tables; longtable requires switching to a single-column portion and restoring the layout. The template loads longtable. Never nest longtable in table,
resizebox or another unbreakable box; X columns require tabularx and do not work
in plain longtable. Use endfirsthead/endhead to repeat column headers and place
the planned caption and label once. Preserve every planned row and comparison
dimension. Do not shrink a tall table into unreadable text.

Keep the sum of explicit p{Wcm} widths well below \linewidth because padding also
uses width. Keep cells concise; move shared qualifications to the caption or
surrounding prose without losing meaning. Render citation keys only through
\citet{...} or \citep{...}; never expose raw cite keys or long unbreakable ASCII
strings as cell text. Use \toprule, \midrule and \bottomrule, without vertical
rules, \hline or a stray backslash after a rule command. Every evidence-bearing
row cites supplied evidence. Use \resizebox{\linewidth}{!}{...} only as a last
resort because it can make text unreadably small.

Before returning, silently verify equal cell counts across rows, wrapping for all
free-text columns, presence of every planned label, absence of duplicate tables,
and that no table can exceed \linewidth.'''

TABLE_AUTHORING_GUIDANCE_MARKDOWN = r'''TABLE AUTHORING CONTRACT
This chapter owns planned tables. Write each one exactly once at its scientifically
appropriate point, preserve its supplied table_id, scientific caption meaning, comparison dimensions and allowed citation
keys. Put <a id="tab:T1"></a> immediately before its descriptive caption and pipe
table, using the supplied label. Discuss it in surrounding prose. The list in
asset_contract.tables is exhaustive; keep cells concise and evidence-backed.'''

TABLE_REPAIR_GUIDANCE = r'''TABLE LAYOUT REPAIR
Deterministic preflight found problems only in the tables listed in
table_layout_warnings. Repair every reported problem while preserving each
affected table's scientific meaning, label, citations, units,
qualifications, rows and comparison dimensions. Restrict table-layout changes
to the listed tables; continue the document-wide prose refinement above.
Asset-contract warnings are a separate repair scope; caption wording may change
to remove self-numbering.

Make each affected table width-bounded by \linewidth and fit its height to a page
or use a standalone multipage longtable with repeated headers. Preserve the
planned caption/label and rows; do not nest longtable inside a float or scaling
box. Move long qualifications out of l/c/r columns into wrapping columns or
table notes. Prefer tabularx with
ragged-right wrapping X columns for free text. Replace inappropriate l/c/r columns,
keep fixed widths conservative, and shorten only redundant wording without losing
meaning. Use resizebox{\linewidth}{!} only when a readable tabularx design is not
feasible. Compilation alone is insufficient: resolve the reported structural
layout problems in the returned source delta.'''


def chapter_asset_contract(packet):
    def entries(kind, id_key):
        return [{k: item.get(k) for k in (id_key, 'section_id', 'label', 'caption_draft')}
                for item in packet.get(kind, [])]
    return {'tables': entries('shared_tables', 'table_id'),
            'figures': entries('shared_figures', 'figure_id')}


def chapter_system(packet):
    if packet.get('chapter_kind') == 'abstract':
        sections = [TASK_GUIDANCE, ABSTRACT_GUIDANCE, ABSTRACT_CHAPTER_GUIDANCE]
    else:
        sections = [TASK_GUIDANCE, MANUSCRIPT_WRITING_GUIDANCE, CHAPTER_GUIDANCE]
    if packet.get('output_format') == 'latex_pdf':
        sections.insert(1, LATEX_AUTHORING_GUIDANCE)
    if packet.get('shared_tables') and packet.get('chapter_kind') != 'abstract':
        sections.append(TABLE_AUTHORING_GUIDANCE_LATEX if packet.get('output_format') == 'latex_pdf'
                        else TABLE_AUTHORING_GUIDANCE_MARKDOWN)
    if packet.get('refinement_scheduled', True):
        sections.append('One whole-document refinement follows assembly. Produce a complete chapter now.')
    else:
        sections.append('This is the final scripted writing pass. Use the supplied completed body for synthesis; no whole-document refinement follows.')
    return '\n'.join(sections)


def chapter_messages(packet, cite_keys=None):
    packet = {**packet, 'asset_contract': chapter_asset_contract(packet)}
    if cite_keys is not None:
        packet = authoring_view(packet, cite_keys)
    messages=[{'role':'system','content':chapter_system(packet)},
              {'role':'user','content':json.dumps(packet,ensure_ascii=False)}]
    if 'chapter_opening' not in packet:
        tail='This previously prepared task expects body-only text. Return the assigned body without its top-level heading or abstract wrapper.'
    elif packet['chapter_kind']=='component':
        tail='Complete the requested unsectioned component. There is no fixed heading. Return only its native content, without a chapter heading.'
    else:
        kind='abstract' if packet['chapter_kind']=='abstract' else 'level-one section'
        tail=(f'The {kind} opening below has already been written. Continue AFTER it. '
              'Return only the continuation, without repeating the opening or adding a closing wrapper.\n'
              'Now continue this chapter:\n\n'+packet['chapter_opening'])
    scope = packet['asset_contract']
    summary = ('Local asset scope: tables=' + json.dumps([t['label'] for t in scope['tables']]) +
               '; figure callouts only=' + json.dumps([f['label'] for f in scope['figures']]) +
               '. Use the supplied owners and caption content; printed numbering belongs to the publisher.\n')
    return [*messages,{'role':'user','content':summary+tail}]

def local_outline(outline,ids):
    return {**outline,'outline_tree':[s for s in outline['outline_tree'] if s['section_id'] in ids]} if outline['outline_tree'] else outline


def assets_for(asset_plan,ids):
    belongs=lambda a:a['section_id'] is None and 'component' in ids or a['section_id'] is not None and a['section_id'].split('.')[0] in ids
    return {**asset_plan,'shared_tables':[a for a in asset_plan['shared_tables'] if belongs(a)],
            'shared_figures':[a for a in asset_plan['shared_figures'] if belongs(a)],
            'required_asset_refs':{sid:refs for sid,refs in asset_plan['required_asset_refs'].items() if sid.split('.')[0] in ids}}


def packet_for(jobs,plan,outline,assets,cards,keys,task,request,completed,format):
    ids=[j['section_id'] for j in jobs]
    paper_ids=list(dict.fromkeys(pid for j in jobs for pid in j['paper_ids']))
    terminal=any(j['role'] in TERMINAL for j in jobs)
    if terminal:paper_ids=list(cards)
    require_evidence_references(authoring_view([job['plan'] for job in jobs] + [item for job in jobs for item in job['prerequisites']],keys),
                                [keys[identity] for identity in paper_ids])
    dependency_text=[]
    selected=local_outline(outline,ids);owned=assets_for(assets,ids)
    owned['shared_tables']=[{**table,'allowed_cite_keys':
        [keys[p] for p in (table['paper_ids'] or paper_ids) if p in keys]}
        for table in owned['shared_tables']]
    global_task={k:v for k,v in task.items() if k!='section_instructions'}
    from language_plan import section_language
    owner=selected['outline_tree'][0] if selected.get('outline_tree') else {}
    default_language_value=request.get('language','ENGLISH').lower()
    output_language=section_language(owner,default_language_value)
    packet={'stage':'chapter_generation','chapter_ids':ids,'task':global_task,
            'section_role':jobs[0]['role'],'refinement_scheduled':policy(request)['refine'],
            'default_language':default_language_value,'output_language':output_language,
            'language_source':'default' if str(owner.get('language','default')).lower()=='default' else 'outline_override',
            'review_thesis':plan['review_thesis'],'organizing_axis':plan['organizing_axis'],
            'navigation':plan['navigation'],
            'confirmed_full_outline':outline if terminal else selected,
            'assigned_sections':[j['plan'] for j in jobs],
            'local_instructions':{sid:text for sid,text in request.get('section_instructions',{}).items() if sid.split('.')[0] in ids},
            'prerequisites':[p for j in jobs for p in j['prerequisites']],
            'assigned_paper_ids':paper_ids,'evidence':cards_plain(paper_ids,cards,keys),
            'completed_dependency_sections':dependency_text,'output_format':format,
            **{k:owned[k] for k in ('shared_figures','shared_tables','required_asset_refs')},
            'local_asset_labels':[a['label'] for kind in ('shared_figures','shared_tables') for a in owned[kind]],
            'required_output_sections':[{'section_id':s['section_id'],'publisher_title_do_not_repeat':s['title'],
                'required_subsection_headings':[{'title':c['title'],'label':section_label(c['section_id'])} for c in s.get('subsections',[])]} for s in selected['outline_tree']],
            **chapter_frame(selected['outline_tree'][0] if selected['outline_tree'] else None,format)}
    return packet



def prepare_packets(ws,contract,outline,assets,cards,keys,task,spec):
    from load_model_config import load_stage_config
    from request_capacity import capacity
    request=read_request(ws);plan=compile_plan(outline,set(keys))
    cfg=load_stage_config('chapter_generation');entries=[]
    for job in plan['jobs']:
        packet=packet_for([job],plan,outline,assets,cards,keys,task,request,{},'markdown' if spec['format']=='docx' else spec['format'])
        path=ws/'05_generation/_internal/chapter_packets'/f"{job['section_id']}.json"
        messages=chapter_messages(packet, keys)
        checked=capacity(messages,cfg) if cfg else None
        save(path,packet);entries.append({'section_id':job['section_id'],'path':str(path),'capacity':checked})
    save(ws/'05_generation/_internal/chapter_packets.json',{'packets':entries})
    return entries


async def generate(workspace,chapter_cfg=None,refine_cfg=None,client=None,execution_ref=None):
    if is_quick(workspace):
        return await generate_quick(workspace,config=chapter_cfg,client=client)
    ws=Path(workspace).resolve();internal=ws/'05_generation/_internal'
    expected_context = load_context(ws) if execution_ref else None
    internal.mkdir(parents=True,exist_ok=True)
    with file_lock(internal/'chapter_pipeline.lock'):
        return await _generate(ws,chapter_cfg,refine_cfg,client,execution_ref,expected_context)


async def wait_figures(ws, preparation_id, figures, timeout, dispatch=False,
                       execution_ref=None, failure=None, owner_state=None, expected_context=None):
    """Join the current worker's dispatch or completed assets, preserving old completed runs."""
    deadline = time.monotonic() + timeout
    owner_state = owner_state if owner_state is not None else {}

    def snapshot():
        worklist = read(ws/'05_generation/_internal/figures_worklist.json')
        if worklist.get('preparation_id') != preparation_id:
            raise GenerationError('PREPARATION_CHANGED', 'Figure preparation changed while waiting; preserve completed work and inspect the current inventory.')
        path = ws / FIGURE_REPORT
        return worklist['items'], read(path) if path.exists() else {}

    def complete(items, report, exact=False):
        current = report.get('preparation_id') == preparation_id
        compatible = current if exact else current or 'preparation_id' not in report
        return (compatible and (not exact or report.get('execution_ref') == execution_ref)
                and report.get('status') == 'SUCCESS' and not figure_files(ws, items))

    def retain(report):
        if (failure and report.get('preparation_id') == preparation_id
                and report.get('status') in ('FAILED', 'PARTIAL_SUCCESS', 'CANCELLED')):
            failure(report)

    while figures:
        figures, report = snapshot()
        current = bool(preparation_id) and report.get('preparation_id') == preparation_id
        # Historical SUCCESS receipts had no preparation ID. They are reusable
        # only with every prepared asset present; unbound active work is not a handoff.
        if complete(figures, report):
            return figures
        assigned = current and report.get('execution_ref') == execution_ref
        if current and not assigned and execution_ref is None:
            raise GenerationError('FIGURE_EXECUTION_CHANGED', 'Figure execution reference changed; do not follow another actor or attempt.')
        if current and report.get('status') in ('FAILED', 'PARTIAL_SUCCESS', 'CANCELLED'):
            retain(report)
            if assigned and not execution_ref:
                raise GenerationError('FIGURES_FAILED', 'Figure command failed without a bound Host observation capability; preserve its diagnostic and completed work.')
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            code = 'FIGURES_DISPATCH_TIMEOUT' if dispatch else 'FIGURES_WAIT_TIMEOUT'
            reason = ('Prepared figure rendering was not dispatched for this preparation; '
                      if dispatch else 'Figures are not complete; ')
            raise GenerationError(code, reason + 'arrange a supported figure retry and immediately resume manuscript generate while the figure task continues; completed work remains.')
        if execution_ref:
            try:
                observation = await asyncio.to_thread(observe_owner, ws, execution_ref,
                                                       timeout=min(remaining, OBSERVE_TIMEOUT_SECONDS),
                                                       expected_context=expected_context)
            except GenerationError as exc:
                if exc.code in ('FIGURE_OWNER_TERMINAL', 'FIGURE_OWNER_UNKNOWN'):
                    latest, receipt = snapshot()
                    retain(receipt)
                    if complete(latest, receipt, exact=True):
                        return latest
                raise
            attempt = observation['subtask']['attempt_id']
            if owner_state.get('attempt_id', attempt) != attempt:
                raise GenerationError('FIGURE_EXECUTION_CHANGED', 'The assigned figure attempt was superseded; preserve the original task diagnostics.')
            owner_state.update(execution_ref=execution_ref, attempt_id=attempt,
                               observation=observation['observation'])
            # The RPC is an async boundary: neither the old report nor an old
            # held-lease probe proves that rendering still exists afterwards.
            latest, receipt = snapshot()
            retain(receipt)
            if complete(latest, receipt, exact=True):
                return latest
            if receipt.get('render_nonce') != report.get('render_nonce'):
                continue
            figures, report = latest, receipt
            assigned = report.get('preparation_id') == preparation_id and report.get('execution_ref') == execution_ref
        if (dispatch and assigned and report.get('status') == 'RUNNING'
                and report.get('stage') == FIGURE_RENDERING and render_active(ws, report) is True):
            return figures
        await asyncio.sleep(min(POLL_SECONDS, max(0, deadline-time.monotonic())))
    return figures


async def _generate(ws,chapter_cfg,refine_cfg,client,execution_ref=None,expected_context=None):
    from manuscript import prepare
    from scripted_generation import invoke, parse_response
    from load_model_config import load_stage_config
    gen=ws/'05_generation'
    existing=next((gen/f'full_draft_v2.{s}' for s in ('tex','md')
                   if (gen/f'full_draft_v2.{s}').exists()),None)
    if existing:
        from manuscript_publication import publication_source
        publication_source(ws)
        result={'status':'SUCCESS','state':'main_editable','artifact':str(existing),
                'model_calls':0,'next_action':'Edit v2 directly and run workflow publish.'}
        status_path=ws/'_status/writing.json'
        previous=read(status_path) if status_path.exists() else {}
        result={**previous,**result}
        result.pop('error',None);result.pop('code',None)
        result.update(accumulate(previous,result,0),model_usage=summarize(ws,WRITING_STAGES))
        result['elapsed_sec']=result['cumulative']['elapsed_sec']
        result['model_calls']=result['model_usage']['totals']['attempts']
        save(status_path,result)
        return result
    saved_packet=read(gen/'refine.packet.json') if (gen/'refine.packet.json').exists() else {}
    if ((gen/'_internal/refinement_task.json').exists() or (gen/'refine.commit.json').exists()
            or 'audit_contract' in saved_packet):
        raise GenerationError('LEGACY_WORKSPACE','Preserve this historical audit task; use a new workspace for ordinary refinement.')
    contract_path=gen/'_internal/manuscript_contract.json'
    if not contract_path.exists() or not (gen/'_internal/chapter_packets.json').exists():prepare(ws)
    contract=read(contract_path)
    if contract.get('pipeline')!='native_v2':
        raise GenerationError('LEGACY_WORKSPACE','Use a new workspace for native generation; import an existing publication source separately.')
    spec=contract['publication'];suffix=extension(spec['format'])
    entries=read(gen/'_internal/chapter_packets.json')['packets']
    packets=[read(e['path']) for e in entries]
    cite_key_map=read(ws/'03_process/cite_keys.json')
    chapter_cfg=chapter_cfg or load_stage_config('chapter_generation')
    refine_cfg=refine_cfg or load_stage_config('refinement_delta')
    if not chapter_cfg or not refine_cfg:raise GenerationError('INPUT_MISSING','chapter and refinement model configurations required')
    started=time.monotonic();status_path=ws/'_status/writing.json'
    previous=read(status_path) if status_path.exists() else {}
    status={'status':'RUNNING','state':'drafting','pipeline':'native_v2','model_calls':0,
            'jobs':previous.get('jobs',{}), 'execution_ref':execution_ref,
            'figure_command_failures':previous.get('figure_command_failures',[])}
    owner_state = previous.get('figure_owner', {}) if previous.get('execution_ref') == execution_ref else {}
    status['figure_owner'] = owner_state
    def update(state=None):
        if state:status['state']=state
        report={**status,**accumulate(previous,status,time.monotonic()-started),
                'model_usage':summarize(ws,WRITING_STAGES)}
        report['elapsed_sec']=report['cumulative']['elapsed_sec']
        report['model_calls']=report['model_usage']['totals']['attempts']
        save(status_path,report)
    update()
    def figure_failure(report):
        if report not in status['figure_command_failures']:
            status['figure_command_failures'].append(report)
        update()
    semaphore=asyncio.Semaphore(read_request(ws)['chapter_concurrency'])
    def completed(packet):
        sid = packet['chapter_ids'][0]
        return (status['jobs'].get(sid, {}).get('state') == 'complete'
                and (gen/'chapters'/f'{sid}.{suffix}').exists())

    async def author(packet):
        sid=packet['chapter_ids'][0];path=gen/'chapters'/f'{sid}.{suffix}'
        if completed(packet):
            return
        status['jobs'][sid]={'state':'running'};update()
        messages=chapter_messages(packet, cite_key_map)
        try:
            async with semaphore:
                text,metrics=await invoke(ws,'chapter_'+sid,messages,chapter_cfg,client=client,json_output=False)
            text,repairs=normalize_citations(text,cite_key_map)
            save(path,complete_chapter(packet,text))
            status['model_calls']+=metrics['model_calls']
            status['jobs'][sid]={'state':'complete','path':str(path),'citation_id_repairs':repairs}
        except Exception as exc:
            status['model_calls']+=getattr(exc,'context',{}).get('model_calls',0)
            status['jobs'][sid]={'state':'failed','error':diagnostic(exc)}
            raise
        finally:update()
    try:
        figure_path = gen/'_internal/figures_worklist.json'
        figures = read(figure_path)['items'] if figure_path.exists() else []
        refinement_scheduled = policy(read_request(ws))['refine']
        body_packets = [packet for packet in packets if packet.get('section_role') not in TERMINAL]
        synthesis_packets = [packet for packet in packets if packet.get('section_role') in TERMINAL]
        groups = [packets] if refinement_scheduled else [body_packets, synthesis_packets]

        async def author_selected(selected):
            # Preserve each strategy's scheduling within both waves. Without
            # refinement, synthesis always receives the complete actual body.
            for group in groups:
                current = [packet for packet in group if packet['chapter_ids'][0] in selected]
                if not current:
                    continue
                if not refinement_scheduled and group is synthesis_packets:
                    body = [{'section_id': packet['chapter_ids'][0],
                             'content': (gen/'chapters'/f"{packet['chapter_ids'][0]}.{suffix}").read_text()}
                            for packet in body_packets]
                    current = [{**packet, 'completed_dependency_sections': body} for packet in current]
                # All siblings finish; only incomplete calls run on resume.
                results = await asyncio.gather(*(author(packet) for packet in current), return_exceptions=True)
                failures = [result for result in results if isinstance(result, BaseException)]
                if failures:
                    raise failures[0]

        producers = {sid for item in figures for sid in figure_context(ws, item['figure_id'])['dependencies']}
        if producers:
            outline = read(gen/'_internal/manuscript_outline.json')['outline']
            jobs = {job['section_id']: job for job in compile_plan(outline, set(cite_key_map))['jobs']}
            pending = list(producers)
            while pending:
                dependencies = set(jobs[pending.pop()]['dependencies']) - producers
                producers.update(dependencies)
                pending.extend(dependencies)
        # The renderer validates the whole batch. Materialize its prerequisite
        # closure first, leaving all other unfinished chapters for render overlap.
        await author_selected(producers)
        remainder = {packet['chapter_ids'][0] for packet in packets} - producers
        if figures and any(packet['chapter_ids'][0] in remainder and not completed(packet) for packet in packets):
            update(WAITING_FIGURE_DISPATCH)
            await wait_figures(ws, contract.get('preparation_id'), figures,
                               refine_cfg.get(FIGURE_WAIT_TIMEOUT_KEY, FIGURE_WAIT_TIMEOUT_SECONDS), dispatch=True,
                               execution_ref=execution_ref, failure=figure_failure, owner_state=owner_state,
                               expected_context=expected_context)
            update('drafting')
        await author_selected(remainder)
        update('waiting_figures')
        figures = await wait_figures(ws, contract.get('preparation_id'), figures,
                                     refine_cfg.get(FIGURE_WAIT_TIMEOUT_KEY, FIGURE_WAIT_TIMEOUT_SECONDS),
                                     execution_ref=execution_ref, failure=figure_failure, owner_state=owner_state,
                                     expected_context=expected_context)
        v1=gen/f'full_draft_v1.{suffix}';v2=gen/f'full_draft_v2.{suffix}'
        if not v1.exists():
            update('assembling')
            outline=read(gen/'_internal/manuscript_outline.json')['outline']
            assemble(ws,outline,packets,spec,figures)
        normalized,repairs=normalize_citations(v1.read_text(),cite_key_map)
        if repairs and (gen/'refine.packet.json').exists():
            raise GenerationError('REFINEMENT_INPUT_CHANGED','Preserved v1 would require citation changes; nothing overwritten')
        if repairs:save(v1,normalized)
        if not policy(read_request(ws))['refine']:
            require_evidence_references(normalized, cite_key_map.values())
            save(v2,normalized)
            update('main_editable')
            status.update(status='SUCCESS',artifact=str(v2),refinement='not_scheduled',
                          next_action=PUBLISH_ACTION+' Repair concrete diagnostics in v2; do not start a full refinement pass.')
            save(status_path,status)
            return status
        update('refining')
        # V1 includes actual image wrappers/captions. Included text dependencies
        # are supplied in full as independent delta targets, never just paths.
        from publication_files import source_bundle
        from native_table_layout import inspect_native_tables
        from native_asset_checks import inspect_native_assets, inspect_chapter_figures
        packet_path=gen/'refine.packet.json'
        sources,paths=source_bundle(v1)
        if packet_path.exists():
            packet=read(packet_path)
            if packet.get('sources')!=sources:
                raise GenerationError('REFINEMENT_INPUT_CHANGED','Current source bundle differs from preserved refinement packet; nothing overwritten')
        else:
            packet={'sources':sources,'output_format':spec['format'],
                    'task':packets[0]['task'],'confirmed_outline':read(gen/'_internal/manuscript_outline.json')['outline'],
                    'resolved_section_languages':contract.get('resolved_section_languages',{})}
        planned_tables=[];seen_tables=set()
        for chapter_packet in packets:
            for table in chapter_packet.get('shared_tables',[]):
                if table['table_id'] not in seen_tables:
                    planned_tables.append(table);seen_tables.add(table['table_id'])
        table_report=(inspect_native_tables(sources['main'],planned_tables)
                      if suffix=='tex' else {'status':'SUCCESS','tables_checked':0,'issues':[]})
        save(gen/'_status/table_layout_precheck.json',table_report)
        request_packet=dict(packet);request_packet.pop('table_layout_warnings',None)
        request_packet.pop('evidence',None)
        request_packet['output_format']='markdown' if suffix=='md' else 'latex_pdf'
        request_packet['resolved_section_languages']=contract.get('resolved_section_languages',{})
        asset_plan = derive(request_packet['confirmed_outline'])
        asset_report = inspect_native_assets(sources, asset_plan, request_packet['output_format'])
        chapters = {p['chapter_ids'][0]: (gen/'chapters'/f"{p['chapter_ids'][0]}.{suffix}").read_text() for p in packets}
        chapter_warnings = inspect_chapter_figures(chapters, request_packet['output_format'])
        asset_report['issues'].extend(chapter_warnings)
        asset_report['status'] = 'WARNING' if asset_report['issues'] else 'SUCCESS'
        save(gen/'_status/asset_contract_precheck.json', asset_report)
        request_packet.pop('asset_contract_warnings', None)
        if asset_report['issues']:
            request_packet['asset_contract_warnings'] = asset_report['issues']
        refine_guidance=REFINE_GUIDANCE
        bibliography_report=inspect_bibliography(sources,suffix=='md')
        request_packet.pop('bibliography_warnings',None)
        if bibliography_report['issues']:
            request_packet['bibliography_warnings']=bibliography_report['issues']
        abstract_report=inspect_abstracts(sources['main'],packets)
        save(gen/'_status/abstract_precheck.json',abstract_report)
        request_packet.pop('abstract_warnings',None)
        if any(p.get('chapter_kind')=='abstract' for p in packets):
            request_packet['abstract_instructions']=[
                {'section_id':p['chapter_ids'][0],'output_language':p['output_language'],
                 'local_instructions':p.get('local_instructions',{})}
                for p in packets if p.get('chapter_kind')=='abstract']
            refine_guidance += '\n' + ABSTRACT_REPAIR_GUIDANCE
        if abstract_report['issues']:
            request_packet['abstract_warnings']=abstract_report['issues']
        if table_report['issues']:
            request_packet['table_layout_warnings']=table_report['issues']
            refine_guidance += '\n' + TABLE_REPAIR_GUIDANCE
        if suffix == 'tex' and not packet_path.exists():
            request_packet.pop('compilation_diagnostics', None)
            request_packet.pop('publication_requirements', None)
            compilation = await asyncio.to_thread(precompile, ws, v1)
            save(gen/'_status/compilation_precheck.json', compilation)
            if compilation['status'] == 'FAILED':
                request_packet['compilation_diagnostics'] = {
                    'errors': compilation['errors'],
                    'task': 'Repair the reported LaTeX source errors in the supplied document while preserving its mathematical meaning and existing content.',
                }
            elif compilation['status'] != 'SUCCESS':
                request_packet['publication_requirements'] = (
                    LATEX_AUTHORING_GUIDANCE + '\nEnsure the complete document uses these template facilities and repair inconsistent mathematical notation and dependencies.'
                )
        source_check=None;source_notes=''
        if suffix=='md':
            check_path=gen/SOURCE_PRECHECK_REPORT
            if packet_path.exists():
                if not check_path.is_file():
                    raise GenerationError('REFINEMENT_INPUT_CHANGED','Saved refinement has no source precheck; use a fresh workspace without overwriting this task')
                source_check=read(check_path)
            else:
                source_check=await asyncio.to_thread(
                    precheck,ws,v1,spec['format'],contract.get('language','english'),
                    timeout_seconds=refine_cfg.get(SOURCE_PRECHECK_TIMEOUT_KEY,TIMEOUT_SECONDS))
                save(check_path,source_check)
            if (source_check.get('source_sha256')!=source_hash(v1)
                    or source_check.get('requested_format')!=spec['format']
                    or v1.read_text()!=sources['main']):
                raise GenerationError('REFINEMENT_INPUT_CHANGED','Source precheck does not match the frozen manuscript and delivery format; nothing overwritten')
            source_notes=diagnostic_notes(source_check,contract.get('language','english'))
        request_packet['refinement_protocol']='source-delta/v1'
        repetition_text=repetition_notes(sources['main'],request_packet['output_format'],
                                         contract.get('language','english'))
        notes='\n\n'.join(text for text in (source_notes,repetition_text) if text)
        messages=[{'role':'system','content':refine_guidance},
                  {'role':'user','content':json.dumps(authoring_view(request_packet,cite_key_map),ensure_ascii=False)}]
        if notes:
            messages.append({'role':'user','content':notes})
        response=gen/'refine.response.txt';delta_path=gen/'delta.json'
        receipt_path=gen/'refine.receipt.json'
        identity=digest({'packet':authoring_view(request_packet,cite_key_map),
                         'repetition_notes':repetition_text,
                         **({'source_precheck_notes':source_notes} if source_check is not None else {}),
                         'guidance':refine_guidance,'config':refine_cfg,
                         'citation_keys':cite_key_map})
        if packet_path.exists() and read(packet_path)!=request_packet:
            raise GenerationError('REFINEMENT_INPUT_CHANGED','Preserved refinement inputs differ; nothing overwritten')
        if not response.exists():
            if receipt_path.exists():
                raise GenerationError('REFINEMENT_INCOMPLETE','Response is missing from a completed call; preserve its receipt and logs')
            save(packet_path,request_packet)
            if repetition_text:save(gen/'repetition.txt',repetition_text)
            if source_notes:save(gen/SOURCE_PRECHECK_NOTES,source_notes)
            text,metrics=await invoke(ws,'refinement_delta',messages,
                                     refine_cfg,client=client,json_output=False)
            status['model_calls']+=metrics['model_calls']
            save(receipt_path,{'identity':identity,'response_sha256':digest(text),'metrics':metrics})
            save(response,text)
        else:
            receipt=read(receipt_path) if receipt_path.exists() else {}
            if receipt.get('identity')!=identity or receipt.get('response_sha256')!=digest(response.read_text()):
                raise GenerationError('REFINEMENT_INPUT_CHANGED','Response does not match its saved inputs; preserve completed work')
        delta=parse_response(response.read_text());save(delta_path,delta)
        result,applied=apply_delta(sources,delta)
        # All validation precedes writes. Retain frozen included files with v1.
        for target,text in result.items():
            text,repairs=normalize_citations(text,cite_key_map)
            result[target]=text
        post_table_report=(inspect_native_tables(result['main'],planned_tables)
                           if suffix=='tex' else {'status':'SUCCESS','tables_checked':0,'issues':[]})
        save(gen/'_status/table_layout_postcheck.json',post_table_report)
        post_asset_report = inspect_native_assets(result, asset_plan, request_packet['output_format'])
        save(gen/'_status/asset_contract_postcheck.json', post_asset_report)
        post_abstract_report=inspect_abstracts(result['main'],packets)
        save(gen/'_status/abstract_postcheck.json',post_abstract_report)
        for target,text in result.items():
            if target!='main':save(paths[target],text)
        save(v2,result['main'])
        status.update(status='SUCCESS',artifact=str(v2),**applied,
                      **({'source_precheck':source_check} if source_check is not None else {}),
                      abstract=post_abstract_report,
                      asset_contract=post_asset_report,
                      table_layout=post_table_report,
                      refinement_applied=True,
                      next_action='Edit v2 and its dependencies directly. '+PUBLISH_ACTION)
        if post_abstract_report['issues']:
            status['next_action']='Review abstract default deviations against user/template exceptions; repair v2 directly where needed. '+PUBLISH_ACTION
        if source_check is not None and source_check.get('status') in (PARTIAL,TIMEOUT,UNAVAILABLE):
            status['next_action']='Source precheck was incomplete; inspect source_precheck and retain publication and visual verification. '+status['next_action']
        update('main_editable')
        return read(status_path)
    except BaseException as exc:
        if status.get('state')=='refining':
            status['refinement_applied']=False
            save(gen/'refine.error.json',diagnostic(exc) if isinstance(exc,Exception) else {'code':'CANCELLED'})
        status.update(status='FAILED',error=diagnostic(exc) if isinstance(exc,Exception) else {'code':'CANCELLED'})
        update();raise
