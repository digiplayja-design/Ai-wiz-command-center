import 'dart:async';

import 'package:flutter/material.dart';

import 'social_appearance.dart';
import 'social_client.dart';
import 'social_design.dart';

/// Keep AI conversations out of the member inbox, call and presence APIs.
Future<void> openSocialAiTeam(BuildContext context, SocialClient client) =>
    _open(context, client, _Directory(client));

Future<void> _open(BuildContext context, SocialClient client, Widget page) async {
  if (!client.available) return;
  await Navigator.of(context).push<void>(
    SocialPageRoute<void>(
      builder: (_) => ListenableBuilder(
        listenable: client,
        builder: (_, _) => client.available
            ? page
            : SocialScaffold(
                appBar: AppBar(title: const Text('KORLIX AI')),
                body: const Center(child: Text('Sign in again to continue.')),
              ),
      ),
    ),
  );
}

Future<SocialMap> _call(SocialClient client, String action,
    [SocialMap params = const {}]) =>
    client.post('ai_team', {'action': action, ...params});

String _problem(Object error) {
  final code = error is SocialException ? error.status : 0;
  return switch (code) {
    401 => 'Sign in again to continue.',
    403 => 'Access unavailable. Return to the AI team and refresh.',
    404 => 'No match found or the AI team is unavailable.',
    429 => 'Request limit reached. Please try again later.',
    503 => 'AI service unavailable. Refresh before retrying.',
    409 => 'A reply may already be pending. Refresh the conversation.',
    400 || 422 => 'Check the information and try again.',
    _ => 'Could not confirm this request. Check your connection and refresh.',
  };
}

Future<bool> _confirm(BuildContext context, SocialClient client,
    String title, String body, String action) async {
  final accepted = await showDialog<bool>(
    context: context,
    builder: (dialog) => ListenableBuilder(
      listenable: client,
      builder: (_, _) => AlertDialog(
        title: Text(title),
        content: SingleChildScrollView(
          child: Text(client.available ? body : 'Your session changed.'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('Cancel'),
          ),
          if (client.available)
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: Text(action),
            ),
        ],
      ),
    ),
  );
  return accepted == true && client.available;
}

Widget _portrait(SocialMap agent, double size) {
  final uri = Uri.tryParse('${agent['avatar_url'] ?? ''}');
  final fallback = Icon(Icons.auto_awesome, size: size * .55);
  return ClipOval(
    child: SizedBox.square(
      dimension: size,
      child: uri != null && uri.scheme == 'https' && uri.host.isNotEmpty
          ? Image.network(uri.toString(), fit: BoxFit.cover,
              errorBuilder: (_, _, _) => fallback)
          : fallback,
    ),
  );
}

/// Private status returned alongside a response, never part of the chat list.
Widget _workdesk(Object? raw) {
  if (raw is! Map || raw['pending'] is! int || raw['url'] is! String) {
    return const SizedBox.shrink();
  }
  final count = raw['pending'] as int;
  final uri = Uri.tryParse(raw['url'] as String);
  if (count < 1 || uri == null || uri.scheme != 'https' ||
      uri.host.isEmpty || uri.userInfo.isNotEmpty || uri.hasQuery) {
    return const SizedBox.shrink();
  }
  final amount = count == 1 ? '1 entry' : '$count entries';
  return Card(
    child: Padding(
      padding: const EdgeInsets.all(12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text('Nova · Private', style: TextStyle(fontWeight: FontWeight.w700)),
          Text('Please add supporting details for $amount in Workdesk → Daily log.'),
          SelectableText(uri.toString()),
        ],
      ),
    ),
  );
}

class _Directory extends StatefulWidget {
  const _Directory(this.client);
  final SocialClient client;
  @override
  State<_Directory> createState() => _DirectoryState();
}

class _DirectoryState extends State<_Directory> {
  Object? _notice;
  List<SocialMap> _agents = [];
  bool _busy = false, _owner = false, _chat = false;
  String _filter = 'All', _query = '';
  String? _error;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await _call(widget.client, 'profiles');
      if (!mounted) return;
      setState(() {
        _agents = socialItems(data['profiles'])
            .where((a) => a['is_ai'] == true)
            .toList();
        _owner = data['is_owner'] == true;
        _chat = data['can_message'] == true;
        _notice = _chat ? data['workdesk'] : null;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _agents = [];
        _notice = null;
        _owner = _chat = false;
        _error = _problem(e);
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _follow(SocialMap agent) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      final response = await _call(widget.client,
          agent['following'] == true ? 'unfollow' : 'follow',
          {'agent_id': agent['agent_id']});
      if (mounted && response['agent_id'] == agent['agent_id']) {
        setState(() => agent['following'] = response['following'] == true);
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(_problem(e))),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _visit(Widget page) async {
    await _open(context, widget.client, page);
    if (mounted && widget.client.available) await _load();
  }

  Widget _card(SocialMap a) => SocialPanel(
    key: ValueKey(a['agent_id']),
    accent: socialColor('violet'),
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(children: [
          _portrait(a, 76),
          const SizedBox(width: 12),
          Expanded(child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Badge(
                backgroundColor: Color(0xFF602CB0),
                textColor: Colors.white,
                label: Text('KORLIX AI'),
              ),
              Text('${a['name']}', style: Theme.of(context).textTheme.titleLarge),
              Text('@${a['handle']}'),
            ],
          )),
        ]),
        const SizedBox(height: 12),
        Text('${a['role']} · ${a['department']}',
            style: const TextStyle(fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text('${a['bio']}'),
        const SizedBox(height: 8),
        Wrap(spacing: 8, children: [
          OutlinedButton(
            onPressed: _busy ? null : () => _follow(a),
            child: Text(a['following'] == true ? 'Unfollow' : 'Follow'),
          ),
          if (_chat)
            FilledButton.icon(
              onPressed: _busy ? null : () => _visit(_Chat(widget.client, a)),
              icon: const Icon(Icons.chat_bubble_outline),
              label: const Text('Message AI'),
            ),
        ]),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final matches = _agents.where((a) {
      final chosen = _filter == 'All' || _filter == a['department'] ||
          (_filter == 'Following' && a['following'] == true);
      return chosen &&
          '${a['name']} @${a['handle']} ${a['role']} ${a['bio']}'
              .toLowerCase().contains(_query);
    }).toList();
    return SocialScaffold(
      appBar: AppBar(
        title: const Text('KORLIX AI team'),
        actions: [
          if (_owner)
            IconButton(
              tooltip: 'Manage AI chat access',
              onPressed: _busy ? null : () => _visit(_Access(widget.client)),
              icon: const Icon(Icons.manage_accounts_outlined),
            ),
          IconButton(
            tooltip: 'Refresh team',
            onPressed: _busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(child: Center(child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 740),
        child: ListView.separated(
          padding: const EdgeInsets.all(16),
          itemCount: matches.length + 1,
          separatorBuilder: (_, _) => const SizedBox(height: 14),
          itemBuilder: (_, i) => i > 0
              ? _card(matches[i - 1])
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (_chat && _notice != null) _workdesk(_notice),
                    TextField(
                      decoration: const InputDecoration(
                        prefixIcon: Icon(Icons.search),
                        labelText: 'Find a name, handle or specialty',
                      ),
                      onChanged: (v) => setState(() => _query = v.trim().toLowerCase()),
                    ),
                    const SizedBox(height: 8),
                    Wrap(spacing: 6, children: [
                      for (final label in const [
                        'All', 'Technology', 'Marketing', 'Revenue', 'Operations', 'Following',
                      ])
                        ChoiceChip(
                          label: Text(label),
                          selected: label == _filter,
                          onSelected: (_) => setState(() => _filter = label),
                        ),
                    ]),
                    if (_busy) const LinearProgressIndicator(),
                    if (_error != null) Text(_error!),
                    if (_agents.isNotEmpty && !_chat)
                      const Text('Following saves an AI profile. Private messaging '
                          'requires owner approval and enabled chat.'),
                    if (matches.isEmpty && !_busy && _error == null)
                      const Text('No matching AI profiles.'),
                  ],
                ),
        ),
      ))),
    );
  }
}

class _Chat extends StatefulWidget {
  const _Chat(this.client, this.agent);
  final SocialClient client;
  final SocialMap agent;
  @override
  State<_Chat> createState() => _ChatState();
}

class _ChatState extends State<_Chat> with WidgetsBindingObserver {
  final _text = TextEditingController();
  Object? _notice;
  List<SocialMap> _messages = [];
  String? _error, _retryId, _retryText;
  bool _sending = false, _loading = false, _ready = false;
  bool _foreground = true;
  Timer? _timer;
  String get _id => widget.agent['agent_id'] as String;
  bool get _pending => _messages.any(
      (m) => m['status'] == 'queued' || m['status'] == 'working');

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_history());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _timer?.cancel();
    if (_foreground) unawaited(_history());
  }

  @override
  void dispose() {
    _timer?.cancel();
    WidgetsBinding.instance.removeObserver(this);
    _text.dispose();
    super.dispose();
  }

  void _failure(Object error) {
    setState(() {
      _error = _problem(error);
      _ready = false;
      _notice = null;
      if (error is SocialException && (error.status == 401 || error.status == 403)) {
        _messages = [];
        _text.clear();
        _retryId = _retryText = null;
      }
    });
  }

  void _schedule() {
    _timer?.cancel();
    if (!_ready || !_foreground || !widget.client.available) return;
    _timer = Timer(Duration(seconds: _pending ? 3 : 30), () {
      if (!mounted) return;
      if (ModalRoute.of(context)?.isCurrent == true) {
        unawaited(_history());
      } else {
        _schedule();
      }
    });
  }

  Future<void> _history() async {
    if (_loading || _sending || !widget.client.available) return;
    _timer?.cancel();
    setState(() => _loading = true);
    try {
      final result = await _call(widget.client, 'history', {'agent_id': _id});
      if (result['messages'] is! List) throw const FormatException();
      if (!mounted) return;
      setState(() {
        _messages = socialItems(result['messages']);
        _notice = _id == 'ops01' ? result['workdesk'] : null;
        _ready = true;
        _error = null;
      });
    } catch (e) {
      if (mounted) _failure(e);
    } finally {
      if (mounted) {
        setState(() => _loading = false);
        _schedule();
      }
    }
  }

  Future<void> _send() async {
    if (!_ready || _loading || _sending || _pending) return;
    final content = _text.text.trim();
    if (content.isEmpty || content.length > 2000) {
      setState(() => _error = 'Write up to 2,000 characters. Some emoji count twice.');
      return;
    }
    _timer?.cancel();
    setState(() => _sending = true);
    final ok = await _confirm(
      context,
      widget.client,
      _id == 'ops01' ? 'Share a general topic with OpenAI?' : 'Share this chat with OpenAI?',
      _id == 'ops01'
          ? 'KORLIX stores this conversation. Nova shares a general topic with OpenAI. '
              'The model does not receive your text or history. Leave out employee details.'
          : 'KORLIX stores your AI conversation. To generate a reply, KORLIX '
          'can send this message and up to six previous messages with '
          'this AI to OpenAI. Leave out sensitive information and passwords. '
          'AI replies can be wrong.',
      'Agree and send',
    );
    if (!mounted) return;
    if (!ok || !_foreground) {
      setState(() => _sending = false);
      _schedule();
      return;
    }

    // Reuse the same UUID after an ambiguous timeout on the same draft.
    if (_retryText != content) {
      _retryText = content;
      _retryId = socialId();
    }
    try {
      final result = await _call(widget.client, 'send', {
        'agent_id': _id,
        'content': content,
        'request_id': _retryId,
        'consent': true,
      });
      if (result['id'] == null) throw const FormatException();
      if (!mounted) return;
      _text.clear();
      _retryId = _retryText = null;
      setState(() {
        _sending = false;
        _ready = false;
        _error = null;
      });
      await _history();
    } catch (e) {
      if (!mounted) return;
      _failure(e);
      setState(() => _sending = false);
    }
  }

  Widget _bubble(SocialMap message) {
    final mine = message['role'] == 'user';
    final status = switch (message['status']) {
      'queued' || 'working' => ' · Awaiting AI reply',
      'failed' => ' · Reply failed',
      'cancelled' => ' · Cancelled',
      _ => '',
    };
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: FractionallySizedBox(
        widthFactor: .88,
        child: SocialPanel(
          accent: socialColor(mine ? 'blue' : 'violet'),
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SelectableText('${message['content']}'),
              const SizedBox(height: 6),
              Text("${mine ? 'You' : 'AI'} · ${socialTime(message['created_at'])}$status",
                  style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final agent = widget.agent;
    return SocialScaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(children: [
          _portrait(agent, 36),
          const SizedBox(width: 8),
          Expanded(child: Text('${agent['name']} · AI',
              maxLines: 1, overflow: TextOverflow.ellipsis)),
        ]),
        actions: [
          IconButton(
            tooltip: 'Refresh replies',
            onPressed: _sending || _loading ? null : _history,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: Center(child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 740),
          child: Column(children: [
            if (_loading && !_ready) const LinearProgressIndicator(),
            if (_notice != null && _foreground)
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .20),
                child: SingleChildScrollView(child: _workdesk(_notice)),
              ),
            Expanded(child: ListView.separated(
              reverse: true,
              padding: const EdgeInsets.all(12),
              itemCount: _messages.length + 1,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (_, index) => index == _messages.length
                  ? Text('${agent['greeting']}')
                  : _bubble(_messages[_messages.length - 1 - index]),
            )),
            if (_error != null)
              Padding(padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: Text(_error!)),
            Padding(
              padding: const EdgeInsets.all(10),
              child: Row(children: [
                Expanded(child: TextField(
                  controller: _text,
                  minLines: 1,
                  maxLines: 3,
                  maxLength: 2000,
                  readOnly: _sending || !_ready,
                  autocorrect: false,
                  enableSuggestions: false,
                  decoration: InputDecoration(
                    labelText: _pending ? 'Waiting for a reply' : 'Message this AI',
                    helperText: 'Private AI chat · Uses OpenAI',
                  ),
                )),
                IconButton.filled(
                  tooltip: 'Review and send',
                  onPressed: !_ready || _pending || _sending || _loading
                      ? null
                      : _send,
                  icon: const Icon(Icons.send_rounded),
                ),
              ]),
            ),
          ]),
        )),
      ),
    );
  }
}

class _Access extends StatefulWidget {
  const _Access(this.client);
  final SocialClient client;
  @override
  State<_Access> createState() => _AccessState();
}

class _AccessState extends State<_Access> {
  final _handle = TextEditingController();
  List<SocialMap> _approved = [];
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(_run(_read));
  }

  @override
  void dispose() {
    _handle.dispose();
    super.dispose();
  }

  Future<void> _run(Future<void> Function() operation) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await operation();
    } catch (e) {
      if (mounted) {
        setState(() {
          if (e is SocialException && (e.status == 401 || e.status == 403)) {
            _approved = [];
            _handle.clear();
          }
          _error = _problem(e);
        });
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _read() async {
    final result = await _call(widget.client, 'approvals');
    if (result['approvals'] is! List) throw const FormatException();
    if (mounted) setState(() => _approved = socialItems(result['approvals']));
  }

  Future<void> _lookup() async {
    final handle = _handle.text.trim().toLowerCase().replaceFirst(RegExp('^@'), '');
    if (!RegExp(r'^[a-z0-9_]{3,24}$').hasMatch(handle)) {
      setState(() => _error = 'Enter an exact Social handle, 3–24 characters.');
      return;
    }
    final member = await _call(widget.client, 'resolve', {'handle': handle});
    if (!mounted) return;
    if (member['handle'] != handle || member['profile_id'] == null) {
      setState(() => _error = 'No exact member match.');
      return;
    }
    if (_approved.any((a) => a['profile_id'] == member['profile_id'])) {
      setState(() => _error = 'This member already has approval.');
      return;
    }
    await _change(member, grant: true);
  }

  Future<void> _change(SocialMap member, {required bool grant}) async {
    final explanation = grant
        ? 'Allow this member to message the entire AI team when chat is enabled.'
        : 'Remove this member’s AI chat access and cancel pending replies.';
    final ok = await _confirm(
      context,
      widget.client,
      grant ? 'Grant AI chat access?' : 'Revoke AI chat access?',
      "@${member['handle']} · ${member['name']}\n\n$explanation",
      grant ? 'Grant access' : 'Revoke access',
    );
    if (!mounted || !ok) return;
    final result = await _call(widget.client, grant ? 'grant' : 'revoke',
        {'profile_id': member['profile_id']});
    if (result['profile_id'] != member['profile_id'] || result['approved'] != grant) {
      throw const FormatException();
    }
    if (!mounted) return;
    if (grant) _handle.clear();
    await _read();
  }

  @override
  Widget build(BuildContext context) => SocialScaffold(
    appBar: AppBar(
      title: const Text('AI chat access'),
      actions: [
        IconButton(
          tooltip: 'Refresh approvals',
          onPressed: _busy ? null : () => _run(_read),
          icon: const Icon(Icons.refresh),
        ),
      ],
    ),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text('Only the owner can approve members. This screen never '
              'displays their conversations.'),
          const SizedBox(height: 12),
          TextField(
            controller: _handle,
            decoration: const InputDecoration(labelText: 'Exact Social handle'),
            enabled: !_busy,
            autocorrect: false,
            enableSuggestions: false,
            onSubmitted: (_) => _run(_lookup),
          ),
          FilledButton(
            onPressed: _busy ? null : () => _run(_lookup),
            child: const Text('Find member'),
          ),
          if (_busy) const LinearProgressIndicator(),
          if (_error != null) Text(_error!),
          const SizedBox(height: 18),
          Text('Approved members', style: Theme.of(context).textTheme.titleMedium),
          if (_approved.isEmpty && !_busy && _error == null)
            const Text('No additional members approved.'),
          for (final member in _approved)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text('${member['name']}'),
              subtitle: Text('@${member['handle']}'),
              trailing: TextButton(
                onPressed: _busy
                    ? null
                    : () => _run(() => _change(member, grant: false)),
                child: const Text('Revoke'),
              ),
            ),
        ],
      ),
    ),
  );
}
