part of 'funnel_sales.dart';

class FunnelDealDialog extends StatefulWidget {
  const FunnelDealDialog({
    super.key,
    required this.id,
    required this.leadId,
    required this.client,
    required this.confirm,
    required this.aiReady,
  });
  final String id, leadId;
  final bool aiReady;
  final FunnelClient client;
  final SalesConfirm confirm;
  @override
  State<FunnelDealDialog> createState() => _FunnelDealDialogState();
}

class _FunnelDealDialogState extends State<FunnelDealDialog> {
  String get _path => '/${widget.id}/sales/leads/${widget.leadId}';
  _Row? _data, _review;
  bool _reviewing = false, _showCoach = false;
  String _summary = '';
  Future<void> _ask() async {
    if (_busy || _reviewing || _summary.trim().isEmpty || _dirty) return;
    final summary = _summary.trim();
    if (!await widget.confirm(
      'Ask NOVA to review this deal?',
      'Send this summary and the saved sales stage to OpenAI. This uses one of your daily funnel drafts.\n\n$summary',
      'Ask NOVA',
    )) {
      return;
    }
    if (!mounted) return;
    setState(() {
      _reviewing = true;
      _failure = null;
      _notice = null;
    });
    try {
      final result = await widget.client.request(
        'POST',
        '$_path/review',
        body: {
          'version': _lead['inbox_version'],
          'summary': summary,
          'confirmed': true,
        },
      );
      if (mounted) setState(() => _review = result);
    } catch (e) {
      if (mounted) {
        setState(() => _failure = e.toString());
        _top();
      }
    } finally {
      if (mounted) setState(() => _reviewing = false);
    }
  }

  Widget _coach() {
    final r = _review;
    return _box([
      TextButton.icon(
        onPressed: () => setState(() => _showCoach = !_showCoach),
        icon: const Icon(Icons.auto_awesome_outlined),
        label: Text(_showCoach ? 'Hide NOVA review' : 'NOVA sales coach'),
      ),
      if (_showCoach) ...[
        if (r == null) ...[
          const Text(
            'Summarize the offer, what the buyer asked for and any timing constraints. Leave out names, contact information and sensitive details.',
            style: _small,
          ),
          _gap,
          TextFormField(
            initialValue: _summary,
            minLines: 3,
            maxLines: 6,
            maxLength: 1200,
            decoration: const InputDecoration(
              labelText: 'Approved deal summary',
            ),
            onChanged: (v) => setState(() => _summary = v),
          ),
          if (_reviewing)
            const LinearProgressIndicator()
          else if (_dirty)
            const Text(
              'Save your changes before requesting a review.',
              style: _small,
            )
          else
            FilledButton.tonal(
              onPressed: _summary.trim().isEmpty ? null : _ask,
              child: const Text('Review summary'),
            ),
        ] else ...[
          const Text('Buying signals', style: TextStyle(color: WfStyle.cyan)),
          Text(r['assessment']),
          _gap,
          const Text('Ask next', style: TextStyle(color: WfStyle.cyan)),
          SelectableText(r['question']),
          _gap,
          Text(
            r['next_step'],
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          _gap,
          const Text(
            'NOVA reply draft · check all details before use',
            style: _small,
          ),
          SelectableText(r['reply']),
          _group([
            TextButton(
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: r['reply']));
                if (mounted) {
                  setState(() => _notice = 'NOVA reply copied.');
                  _top();
                }
              },
              child: const Text('Copy NOVA draft'),
            ),
            TextButton(
              onPressed: () async {
                if (_next.isNotEmpty &&
                    !await widget.confirm(
                      'Replace next step?',
                      r['next_step'],
                      'Replace step',
                    )) {
                  return;
                }
                if (mounted) {
                  _change(() {
                    _next = r['next_step'];
                    _revision++;
                  });
                }
              },
              child: const Text('Use next step'),
            ),
            TextButton(
              onPressed: () => setState(() => _review = null),
              child: const Text('Revise summary'),
            ),
          ]),
          const Text(
            'The review is temporary. Save the deal to keep a selected next step.',
            style: _small,
          ),
        ],
      ],
    ], edge: WfStyle.violet.withValues(alpha: .4));
  }

  _Row get _lead => _data!['lead'];
  String _stage = 'new',
      _milestone = '',
      _amount = '',
      _note = '',
      _next = '',
      _reason = '',
      _task = '';
  String? _booking, _failure, _notice;
  int? _member;
  DateTime? _due;
  bool _dirty = false, _busy = false;
  bool get _closed => ['won', 'lost'].contains(_stage);
  int _revision = 0;
  final _scroll = ScrollController();
  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _scroll.dispose();
    super.dispose();
  }

  void _top() {
    if (_scroll.hasClients) _scroll.jumpTo(0);
  }

  Future<void> _load({
    String method = 'GET',
    String suffix = '',
    _Row? body,
    String? message,
  }) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _failure = null;
      _notice = null;
    });
    try {
      final data = await widget.client.request(
        method,
        _path + suffix,
        body: body,
      );
      if (!mounted) return;
      final d = data['deal'], amount = d['amount_cents'];
      setState(() {
        _data = data;
        _summary = "";
        _review = null;
        _showCoach = false;
        _stage = _lead['inbox_status'];
        _note = _lead['private_note'] ?? '';
        _milestone = d['milestone'] ?? '';
        _amount = amount == null ? '' : (amount / 100).toStringAsFixed(2);
        _next = d['next_step'] ?? '';
        _reason = d['reason'] ?? '';
        _booking = d['booking_id'];
        _due = DateTime.tryParse('${d['due_at']}')?.toLocal();
        _member = null;
        _task = '';
        _revision++;
        _dirty = false;
        _notice = message;
      });
      _top();
    } catch (e) {
      if (mounted) {
        setState(() => _failure = e.toString());
        _top();
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _change(VoidCallback action) {
    setState(() {
      action();
      _dirty = true;
      _notice = null;
    });
  }

  Future<void> _close([String? action]) async {
    if (_busy) return;
    if ((_dirty || _task.trim().isNotEmpty) &&
        !await widget.confirm(
          'Discard unsaved details?',
          'Only previously saved changes will be kept.',
          'Discard changes',
        )) {
      return;
    }
    if (mounted) Navigator.of(context).pop(action);
  }

  Future<void> _save() async {
    final price = _amount.trim();
    if (price.isNotEmpty && !RegExp(r'^\d{1,9}(\.\d{1,2})?$').hasMatch(price)) {
      setState(
        () => _failure =
            'Enter up to nine digits and two decimal places, such as 1250.50.',
      );
      _top();
      return;
    }
    final bits = price.split('.');
    final cents = price.isEmpty
        ? null
        : int.parse(bits.first) * 100 +
              (bits.length == 2 ? int.parse(bits.last.padRight(2, '0')) : 0);
    final closing = _closed && _stage != _lead['inbox_status'];
    if (closing &&
        !await widget.confirm(
          'Mark this deal ${_stages[_stage]!.toLowerCase()}?',
          'This clears its next step and due date. Existing Workforce tasks and follow-up schedules continue independently. Review those separately.',
          'Confirm outcome',
        )) {
      return;
    }
    if (!mounted) return;
    await _load(
      method: 'PUT',
      body: {
        'version': _lead['inbox_version'],
        'stage': _stage,
        'milestone': _milestone,
        'amount_cents': cents,
        'reason': _stage == 'lost' ? _reason : '',
        'private_note': _note,
        'next_step': _closed ? '' : _next,
        'due_at': _closed ? null : _due?.toUtc().toIso8601String(),
        'booking_id': _booking,
        'confirmed': closing,
      },
      message: 'Deal saved. The lead inbox is up to date.',
    );
  }

  Future<void> _assign() async {
    if (_member == null || _dirty || _task.trim().isEmpty || _closed) return;
    final m = _rows(_data!['team'])[_member!];
    if (!await widget.confirm(
      'Create a Workforce task?',
      'Assign to ${m['display_name']} in ${m['workspace']}. The task text and due date are visible to the assignee and workspace managers. Private notes stay here.\n\n${_task.trim()}\n${_time(_due)}',
      'Create task',
    )) {
      return;
    }
    if (!mounted) return;
    await _load(
      method: 'POST',
      suffix: '/handoff',
      body: {
        'confirmed': true,
        'version': _lead['inbox_version'],
        'org': m['org'],
        'member': m['member'],
        'member_version': m['member_version'],
        'display_name': m['display_name'],
        'details': _task.trim(),
      },
      message: 'Task created in Workforce.',
    );
  }

  Future<void> _pick() async {
    final today = DateTime.now(), d = _due ?? today;
    final date = await showDatePicker(
      context: context,
      initialDate: d,
      firstDate: DateTime(d.year - 10),
      lastDate: DateTime(today.year + 20),
    );
    if (!mounted || date == null) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(d),
    );
    if (mounted && time != null) {
      _change(
        () => _due = DateTime(
          date.year,
          date.month,
          date.day,
          time.hour,
          time.minute,
        ),
      );
    }
  }

  Widget _input(
    String label,
    String value,
    ValueChanged<String> update, {
    int lines = 1,
    int max = 260,
    bool money = false,
  }) => Padding(
    padding: const EdgeInsets.only(top: 14),
    child: TextFormField(
      key: ValueKey('$label-$_revision'),
      initialValue: value,
      maxLength: max,
      minLines: lines,
      maxLines: lines == 1 ? 1 : 8,
      keyboardType: money
          ? const TextInputType.numberWithOptions(decimal: true)
          : null,
      decoration: InputDecoration(
        labelText: label,
        counterText: lines == 1 ? '' : null,
      ),
      onChanged: (v) => _change(() => update(v)),
    ),
  );
  @override
  Widget build(BuildContext context) {
    return Theme(
      data: WfStyle.theme,
      child: PopScope<String>(
        canPop: !_busy && !_dirty && _task.trim().isEmpty,
        onPopInvokedWithResult: (popped, result) {
          if (!popped && !_busy) _close();
        },
        child: Dialog(
          insetPadding: const EdgeInsets.symmetric(
            horizontal: 10,
            vertical: 18,
          ),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 680, maxHeight: 900),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          _data == null ? 'Deal details' : _lead['name'],
                          style: _titleStyle,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                      IconButton(
                        tooltip: 'Close deal',
                        onPressed: _busy ? null : () => _close(),
                        icon: const Icon(Icons.close),
                      ),
                    ],
                  ),
                  if (_busy) const LinearProgressIndicator(),
                  Flexible(
                    child: SingleChildScrollView(
                      controller: _scroll,
                      child: AbsorbPointer(
                        absorbing: _busy || _reviewing,
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (_failure != null) ...[
                              Text(
                                _failure!,
                                style: const TextStyle(color: WfStyle.danger),
                              ),
                              if (_data == null)
                                TextButton(
                                  onPressed: _load,
                                  child: const Text('Retry'),
                                ),
                              _gap,
                            ],
                            if (_notice != null) ...[
                              Text(
                                _notice!,
                                style: const TextStyle(color: WfStyle.cyan),
                              ),
                              _gap,
                            ],
                            if (_data != null) ..._body(),
                          ],
                        ),
                      ),
                    ),
                  ),
                  if (_data != null) ...[
                    const Divider(),
                    _group([
                      TextButton(
                        onPressed: _busy ? null : () => _close(),
                        child: const Text('Back'),
                      ),
                      FilledButton.icon(
                        onPressed:
                            _busy ||
                                _reviewing ||
                                !_dirty ||
                                _task.trim().isNotEmpty
                            ? null
                            : _save,
                        icon: const Icon(Icons.check, size: 18),
                        label: const Text('Save deal'),
                      ),
                    ]),
                  ],
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  List<Widget> _body() {
    final data = _data!, lead = _lead;
    final bookings = _rows(data['bookings']),
        team = _rows(data['team']),
        task = data['task'];
    final hasTask =
        task != null && !['cancelled', 'done'].contains(task['status']);
    return [
      SelectableText(
        [
          lead['email'],
          if ((lead['phone'] ?? '') != '') lead['phone'],
        ].join('   ·   '),
      ),
      Text(
        [
          _time(lead['created_at']),
          if (lead['contact_id'] != null) 'In CRM',
          if (lead['outcome']?['route_name'] != null)
            lead['outcome']['route_name'],
        ].join('   ·   '),
        style: _small,
      ),
      if ((lead['message'] ?? '') != '') ...[
        _gap,
        SelectableText(lead['message']),
      ],
      for (final a in _rows(lead['answers'])) ...[
        _gap,
        Text(a['label'], style: _small),
        Text(a['value'] ?? ''),
      ],
      _gap,
      _box([
        const Text(
          'Suggested next step',
          style: TextStyle(color: WfStyle.cyan, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 5),
        Text(data['suggestion']),
        if (!_closed && _next.trim().isEmpty && !_dirty)
          TextButton(
            onPressed: () {
              _change(() {
                _next = data['suggestion'];
                _revision++;
              });
            },
            child: const Text('Use suggestion'),
          ),
      ], background: WfStyle.background),
      if (widget.aiReady &&
          !_closed &&
          !['won', 'lost'].contains(_lead['inbox_status']))
        _coach(),
      const Text('Sales stage', style: _titleStyle),
      _gap,
      _group([
        for (final s in _stages.entries)
          ChoiceChip(
            label: Text(s.value),
            selected: _stage == s.key,
            onSelected: (_) => _change(() => _stage = s.key),
          ),
      ]),
      _gap,
      DropdownButtonFormField<String>(
        key: ValueKey('milestones-$_revision'),
        isExpanded: true,
        initialValue: _milestone,
        decoration: const InputDecoration(labelText: 'Milestone'),
        items: [
          for (final s in _steps.entries)
            DropdownMenuItem(value: s.key, child: Text(s.value)),
        ],
        onChanged: (v) => _change(() => _milestone = v ?? ''),
      ),
      _input(
        'Deal value (USD)',
        _amount,
        (x) => _amount = x,
        max: 12,
        money: true,
      ),
      if (_stage == 'lost')
        _input('Reason for loss', _reason, (x) => _reason = x, max: 250),
      if (!_closed) ...[
        _input('Next step', _next, (x) => _next = x),
        _gap,
        Text(_time(_due), style: const TextStyle(color: WfStyle.gold)),
        _group([
          TextButton.icon(
            icon: const Icon(Icons.event_outlined),
            onPressed: _pick,
            label: const Text('Set due date'),
          ),
          TextButton(
            onPressed: () {
              final now = DateTime.now();
              _change(
                () => _due = DateTime(now.year, now.month, now.day + 1, 9),
              );
            },
            child: const Text('Tomorrow at 9 AM'),
          ),
          if (_due != null)
            TextButton(
              onPressed: () => _change(() => _due = null),
              child: const Text('Clear date'),
            ),
        ]),
        const Text(
          'Local time. This reminder appears in Sales desk. It does not schedule a message.',
          style: _small,
        ),
      ],
      _input('Private note', _note, (x) => _note = x, max: 4000, lines: 2),
      const Text('2MEETU booking', style: _titleStyle),
      _gap,
      if (bookings.isEmpty)
        const Text(
          'No confirmed or completed bookings with this email. Only your own appointments can be linked.',
          style: _small,
        )
      else ...[
        for (final b in bookings)
          CheckboxListTile(
            contentPadding: EdgeInsets.zero,
            controlAffinity: ListTileControlAffinity.leading,
            title: Text(b['title']),
            subtitle: Text(
              '${_time(b['starts_at'])} · ${_readable(b['state'])}',
            ),
            value: _booking == b['id'],
            onChanged:
                !['confirmed', 'completed'].contains(b['state']) &&
                    _booking != b['id']
                ? null
                : (v) => _change(() => _booking = v == true ? b['id'] : null),
          ),
        const Text(
          'Choose one existing booking. Linking it keeps the appointment unchanged.',
          style: _small,
        ),
      ],
      if (_dirty && _task.trim().isNotEmpty)
        TextButton(
          onPressed: () => setState(() {
            _task = '';
            _member = null;
          }),
          child: const Text('Discard pending task to save deal'),
        ),
      const Divider(height: 30),
      const Text('Team handoff', style: _titleStyle),
      _gap,
      if (task != null)
        Text(
          '${task['assignee']} · ${_readable(task['status'])} · ${_time(task['due_at'])}',
        ),
      if (hasTask)
        const Text(
          'Manage this task and its due date in Workforce.',
          style: _small,
        )
      else if (!_closed) ...[
        if (team.isEmpty)
          const Text(
            'Add a teammate in your Workforce workspace to assign a task.',
            style: _small,
          )
        else if (_dirty)
          const Text('Save the deal before assigning a task.', style: _small)
        else ...[
          DropdownButtonFormField<int>(
            isExpanded: true,
            key: ValueKey('team-$_revision'),
            initialValue: _member,
            decoration: const InputDecoration(labelText: 'Assign in Workforce'),
            items: [
              for (int i = 0; i < team.length; i++)
                DropdownMenuItem(
                  value: i,
                  child: Text(
                    [
                      team[i]['display_name'],
                      team[i]['workspace'],
                      if ((team[i]['role'] ?? '') != '') team[i]['role'],
                    ].join(' · '),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
            ],
            onChanged: (i) => setState(() => _member = i),
          ),
          if (_member != null) ...[
            _gap,
            const Text(
              'Share only the details the team needs. No contact information is copied automatically.',
              style: _small,
            ),
            _gap,
            TextFormField(
              key: ValueKey('task-$_revision'),
              initialValue: _task,
              minLines: 2,
              maxLines: 6,
              maxLength: 2000,
              decoration: const InputDecoration(
                labelText: 'Shared task instructions',
              ),
              onChanged: (v) => setState(() => _task = v),
            ),
            _group([
              FilledButton.tonal(
                onPressed: _task.trim().isEmpty ? null : _assign,
                child: const Text('Review handoff'),
              ),
              TextButton(
                onPressed: () => setState(() {
                  _task = '';
                  _member = null;
                  _revision++;
                }),
                child: const Text('Cancel handoff'),
              ),
            ]),
          ],
        ],
      ],
      const Divider(height: 30),
      const Text('Follow-ups', style: _titleStyle),
      Text(
        '${data['pending']} pending tasks. Closing this deal leaves existing schedules in place.',
        style: _small,
      ),
      if (!_closed && data['reply'] != null) ...[
        _gap,
        _box([
          const Text('Reply draft · review before use', style: _small),
          _gap,
          SelectableText(data['reply']),
          TextButton.icon(
            onPressed: () async {
              await Clipboard.setData(ClipboardData(text: data['reply']));
              if (mounted) {
                setState(() => _notice = 'Reply copied.');
                _top();
              }
            },
            icon: const Icon(Icons.copy_outlined),
            label: const Text('Copy reply'),
          ),
        ], background: WfStyle.background),
      ],
      _group([
        if (!_closed)
          OutlinedButton(
            onPressed: _dirty ? null : () => _close('queue'),
            child: const Text('Queue follow-up'),
          ),
        TextButton(
          onPressed: () => _close('review'),
          child: const Text('Review follow-ups'),
        ),
      ]),
      const Divider(height: 30),
      const Text('Deal history', style: _titleStyle),
      for (final x in _rows(data['history']))
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: Icon(
            x['kind'] == 'handoff' ? Icons.group_outlined : Icons.history,
            color: WfStyle.cyan,
          ),
          title: Text('${_stages[x['stage']]} · ${_usd(x['amount_cents'])}'),
          subtitle: Text(
            '${_time(x['recorded_at'])} · ${_readable(x['kind'])}',
          ),
        ),
      Text('Inquiry received · ${_time(lead['created_at'])}', style: _small),
      _gap,
    ];
  }
}
