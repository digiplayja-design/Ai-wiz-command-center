part of 'funnel_sales.dart';

class FunnelExperiment extends StatefulWidget {
  const FunnelExperiment({
    super.key,
    required this.id,
    required this.client,
    required this.dirty,
    required this.version,
    required this.confirm,
    required this.onDraft,
    required this.onPage,
  });
  final String id;
  final FunnelClient client;
  final int version;
  final bool dirty;
  final SalesConfirm confirm;
  final ValueChanged<Map<String, dynamic>> onDraft;
  final VoidCallback onPage;
  @override
  State<FunnelExperiment> createState() => _FunnelExperimentState();
}

class _FunnelExperimentState extends State<FunnelExperiment> {
  final _headline = TextEditingController(), _cta = TextEditingController();
  _Row? _data;
  bool _busy = false;
  int _op = 0;
  String? _failure;
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void didUpdateWidget(FunnelExperiment old) {
    super.didUpdateWidget(old);
    if (old.id != widget.id ||
        old.client != widget.client ||
        old.version != widget.version) {
      _data = null;
      _load();
    }
  }

  @override
  void dispose() {
    _headline.dispose();
    _cta.dispose();
    super.dispose();
  }

  Future<void> _load({String action = '', _Row? body}) async {
    final stamp = ++_op;
    setState(() {
      _busy = true;
      _failure = null;
    });
    try {
      final d = await widget.client.request(
        body == null ? 'GET' : 'POST',
        '/${widget.id}/sales/tests$action',
        body: body,
      );
      if (!mounted || stamp != _op) return;
      if (_data == null ||
          body != null ||
          _data?['published_version'] != d['published_version']) {
        _headline.text = d['published']?['headline'] ?? '';
        _cta.text = d['published']?['cta'] ?? '';
      }
      setState(() => _data = d);
    } catch (e) {
      if (mounted && stamp == _op) setState(() => _failure = e.toString());
    } finally {
      if (mounted && stamp == _op) setState(() => _busy = false);
    }
  }

  Future<void> _test([_Row? active]) async {
    final start = active == null, d = _data!, op = _op;
    final h = _headline.text.trim(), c = _cta.text.trim();
    if (start && (widget.dirty || d['version'] != widget.version)) return;
    final ok = await widget.confirm(
      start ? 'Start a live A/B test?' : 'End this test?',
      start
          ? 'About half of new requests will see this version on the published page.\n\n$h\n$c\n\nThis changes only the headline and button. It does not launch an ad.'
          : 'New visitors will see the original page again. Submitted inquiries and test results will be kept.',
      start ? 'Start live test' : 'End test',
    );
    if (!mounted || !ok || op != _op) return;
    await _load(
      action: start ? '/start' : '/stop',
      body: {
        'confirmed': true,
        'version': d['version'],
        if (start) ...{
          'published_version': d['published_version'],
          'headline': h,
          'cta': c,
        } else
          'id': active['id'],
      },
    );
  }

  Future<void> _copy(_Row v) async {
    final op = _op;
    if (!await widget.confirm(
      'Use this copy in the draft?',
      'Replace the draft headline and button. You can preview the page before saving and publishing.\n\n${v['headline']}\n${v['cta']}',
      'Use in draft',
    )) {
      return;
    }
    if (mounted && op == _op && !widget.dirty) widget.onDraft(v);
  }

  Widget _copyCard(
    String label,
    _Row v,
    Color color, {
    _Row? result,
    String arm = 'a',
    bool copy = false,
  }) {
    final views = result?['views_$arm'] ?? 0,
        leads = result?['leads_$arm'] ?? 0,
        won = result?['won_$arm'] ?? 0;
    return _box(
      [
        Text(
          label,
          style: TextStyle(color: color, fontWeight: FontWeight.bold),
        ),
        _gap,
        Text(v['headline'], style: _titleStyle),
        _gap,
        DecoratedBox(
          decoration: BoxDecoration(
            color: color.withValues(alpha: .13),
            borderRadius: BorderRadius.circular(22),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 9),
            child: Text(
              v['cta'],
              style: TextStyle(color: color, fontWeight: FontWeight.bold),
            ),
          ),
        ),
        if (result != null) ...[
          _meter('Inquiry rate', _rate(leads, views), leads, views, color),
          _gap,
          Text('$views views  ·  $leads inquiries  ·  $won won', style: _small),
        ],
        if (copy)
          TextButton.icon(
            icon: const Icon(Icons.edit_outlined, size: 16),
            onPressed: () => _copy(v),
            label: Text('Use ${arm.toUpperCase()} in draft'),
          ),
      ],
      edge: color.withValues(alpha: .36),
      background: WfStyle.background,
    );
  }

  Widget _pair(Widget a, Widget b) => LayoutBuilder(
    builder: (_, box) => box.maxWidth < 620
        ? Column(children: [a, b])
        : Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(child: a),
              const SizedBox(width: 12),
              Expanded(child: b),
            ],
          ),
  );
  Widget _comparison(_Row t, bool canCopy) {
    final live = t['ended_at'] == null;
    final reason = live
        ? 'Running'
        : t['reason'] == 'page_changed'
        ? 'Ended on page change'
        : 'Ended by owner';
    final a = t['views_a'], b = t['views_b'];
    final diff = a == 0 || b == 0
        ? null
        : 100 * (t['leads_b'] / b - t['leads_a'] / a);
    return _box([
      _group([
        WfBadge(reason, color: live ? WfStyle.cyan : WfStyle.muted),
        Text('Started ${_time(t['started_at'])}', style: _small),
      ]),
      _gap,
      _pair(
        _copyCard(
          'A · Original',
          t['original'],
          WfStyle.cyan,
          result: t,
          copy: canCopy,
        ),
        _copyCard(
          'B · Challenger',
          t['variant'],
          WfStyle.violet,
          result: t,
          arm: 'b',
          copy: canCopy,
        ),
      ),
      Text(
        diff == null
            ? 'Waiting for traffic on both versions.'
            : 'B minus A · ${diff > 0 ? '+' : ''}${diff.toStringAsFixed(2)} percentage points',
        style: const TextStyle(fontWeight: FontWeight.w600),
      ),
      const Text(
        'Small samples can be misleading. Compare qualified outcomes and wins before changing the page.',
        style: _small,
      ),
      if (live) ...[
        _gap,
        OutlinedButton(
          onPressed: () => _test(t),
          child: const Text('End A/B test'),
        ),
      ],
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final d = _data, page = d?['published'], tests = _rows(d?['tests']);
    final running = tests.any((x) => x['ended_at'] == null);
    final ready = !widget.dirty && widget.version == d?['version'];
    final h = _headline.text.trim(), c = _cta.text.trim();
    final valid =
        page != null &&
        h.isNotEmpty &&
        c.isNotEmpty &&
        (page['headline'] != h || page['cta'] != c);
    return AbsorbPointer(
      absorbing: _busy,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _group([
            const Icon(Icons.science_outlined, color: WfStyle.cyan),
            const Text('A/B test', style: _titleStyle),
            IconButton(
              tooltip: 'Refresh test',
              onPressed: _load,
              icon: const Icon(Icons.refresh),
            ),
          ]),
          const Text(
            'Each new page request gets an equal chance of A or B. Views can include repeat visits and bots. Inquiries are credited to the form that was shown. Pausing or publishing ends a running test.',
            style: _small,
          ),
          _gap,
          if (_busy) const LinearProgressIndicator(),
          if (_failure != null) _error(_failure!, _load),
          if (d != null) ...[
            if (!ready)
              _box([
                Text(
                  widget.dirty
                      ? 'Save your edits before starting a test or applying a version.'
                      : 'The saved page changed. Reload the saved draft before testing.',
                ),
              ]),
            if (page == null)
              _box([
                const Text('Publish a page to begin comparing versions.'),
                TextButton(
                  onPressed: widget.onPage,
                  child: const Text('Return to page'),
                ),
              ]),
            if (!running && page != null && ready)
              _box([
                const Text('Try one change at a time', style: _titleStyle),
                _gap,
                TextField(
                  controller: _headline,
                  maxLength: 160,
                  maxLines: 3,
                  minLines: 1,
                  decoration: const InputDecoration(labelText: 'B headline'),
                  onChanged: (_) => setState(() {}),
                ),
                TextField(
                  controller: _cta,
                  maxLength: 60,
                  decoration: const InputDecoration(
                    labelText: 'B button label',
                  ),
                  onChanged: (_) => setState(() {}),
                ),
                _pair(
                  _copyCard('A · Published', page, WfStyle.cyan),
                  _copyCard('B · Preview', {
                    'headline': h,
                    'cta': c,
                  }, WfStyle.violet),
                ),
                FilledButton(
                  onPressed: valid ? () => _test() : null,
                  child: const Text('Review live test'),
                ),
              ]),
            if (tests.isNotEmpty) ...[
              Text(
                running ? 'Live test and recent results' : 'Recent results',
                style: _titleStyle,
              ),
              _gap,
            ],
            for (final test in tests) _comparison(test, !running && ready),
          ],
        ],
      ),
    );
  }
}
