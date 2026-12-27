import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import 'social_appearance.dart';
import 'social_client.dart';
import 'social_design.dart';

/// Keep AI conversations out of the member inbox, call and presence APIs.
Future<void> openSocialAiTeam(
  BuildContext context,
  SocialClient client, {
  String initialQuery = '',
}) => _open(context, client, _Directory(client, initialQuery.trim()));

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
    [SocialMap params = const {}]) async {
  if (!client.available) throw const SocialException('Session changed', 401);
  final result = await client.post('ai_team', {'action': action, ...params});
  if (!client.available) throw const SocialException('Session changed', 401);
  return result;
}

final _agentId = RegExp(r'^(?:(?:tech|mkt|rev)(?:0[1-9]|10)|ops01)$');
final _memberId = RegExp(
  r'^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$',
  caseSensitive: false,
);
const _departments = ['Technology', 'Marketing', 'Revenue', 'Operations'];

List<SocialMap> _profiles(Object? raw) {
  if (raw is! List) throw const FormatException();
  final seen = <String>{};
  final rows = socialItems(raw).where((a) {
    final id = a['agent_id'];
    return a['is_ai'] == true && id is String && _agentId.hasMatch(id) &&
        _departments.contains(a['department']) &&
        const ['name', 'handle', 'role', 'bio', 'greeting'].every(
          (key) => a[key] is String && (a[key] as String).trim().isNotEmpty,
        ) && seen.add(id);
  }).toList();
  // Make both leads easy to find even when the API sorts by database ID.
  int rank(SocialMap p) => switch (p['agent_id']) {
    'tech01' => 0,
    'ops01' => 1,
    _ => 2 + _departments.indexOf(p['department'] as String),
  };
  rows.sort((a, b) {
    final group = rank(a).compareTo(rank(b));
    return group != 0 ? group : (a['agent_id'] as String).compareTo(b['agent_id'] as String);
  });
  if (raw.isNotEmpty && rows.isEmpty) throw const FormatException();
  return rows;
}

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

Widget _portrait(SocialClient client, SocialMap agent, double size) {
  // These are public static portraits. Never forward the member's credentials
  // or fetch arbitrary URLs from profile data. The API may return a relative path.
  final base = Uri.tryParse(client.baseUrl);
  final origin = base == null ? null : Uri.base.resolveUri(base);
  final path = '/social/ai-team/avatars/${agent['agent_id']}.webp';
  final uri = origin != null && origin.scheme == 'https' &&
      origin.host.isNotEmpty && origin.userInfo.isEmpty &&
      (agent['avatar_url'] != null || agent['avatar_path'] != null)
      ? origin.resolve(path)
      : null;
  final fallback = ColoredBox(
    color: const Color(0xffeae3fc),
    child: Icon(Icons.auto_awesome, size: size * .55, color: const Color(0xff6537af)),
  );
  return ClipOval(
    child: SizedBox.square(
      dimension: size,
      child: uri != null
          ? Image.network(uri.toString(), fit: BoxFit.cover, excludeFromSemantics: true,
              cacheWidth: (size * 3).round(),
              errorBuilder: (_, _, _) => fallback)
          : fallback,
    ),
  );
}

/// Private status returned alongside a response, never part of the chat list.
Widget _workdesk(BuildContext context, SocialClient client, Object? raw) {
  if (raw is! Map || raw['pending'] is! int || raw['url'] is! String) {
    return const SizedBox.shrink();
  }
  final count = raw['pending'] as int;
  final uri = Uri.tryParse(raw['url'] as String);
  if (count < 1 || uri == null || uri.scheme != 'https' ||
      !uri.host.endsWith('.digiplayja.chatgpt.site') || uri.port != 443 ||
      uri.userInfo.isNotEmpty || uri.hasQuery) {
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
          Text('Please add supporting details for $amount in your daily log.'),
          TextButton.icon(
            onPressed: () async {
              if (!client.available) return;
              try {
                if (await launchUrl(uri, mode: LaunchMode.externalApplication)) return;
              } catch (_) {
                // Keep the private destination out of error messages.
              }
              if (context.mounted && client.available) {
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('Open Workdesk in your browser to continue.')),
                );
              }
            },
            icon: const Icon(Icons.open_in_new),
            label: const Text('Open Workdesk'),
          ),
        ],
      ),
    ),
  );
}

class _Directory extends StatefulWidget {
  const _Directory(this.client, this.initialQuery);
  final SocialClient client;
  final String initialQuery;
  @override
  State<_Directory> createState() => _DirectoryState();
}

class _DirectoryState extends State<_Directory> with WidgetsBindingObserver {
  late final _search = TextEditingController(text: widget.initialQuery);
  Object? _notice;
  Timer? _refresh;
  List<SocialMap> _agents = [];
  bool _busy = false, _owner = false, _chat = false, _foreground = true;
  int _generation = 0;
  String _filter = 'All';
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    unawaited(_load());
  }

  @override
  void dispose() {
    _refresh?.cancel();
    _search.dispose();
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    if (!_foreground) {
      _refresh?.cancel();
      ++_generation;
      setState(() {
        _notice = null;
        _owner = _chat = _busy = false;
        _agents = [];
      });
    } else if (ModalRoute.of(context)?.isCurrent == true) {
      unawaited(_load());
    }
  }

  bool _current(int generation) => mounted && widget.client.available &&
      _foreground && generation == _generation;

  void _scheduleNotice() {
    _refresh?.cancel();
    if (!_foreground || _notice == null || !_chat || !widget.client.available) return;
    // Only a bound, approved account receives a notice, including pending zero.
    _refresh = Timer(const Duration(seconds: 45), () {
      if (!mounted || ModalRoute.of(context)?.isCurrent != true) return;
      unawaited(_load());
    });
  }

  Future<void> _load() async {
    if (_busy || !_foreground || !widget.client.available) return;
    _refresh?.cancel();
    final generation = ++_generation;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final data = await _call(widget.client, 'profiles');
      if (!_current(generation)) return;
      final agents = _profiles(data['profiles']);
      setState(() {
        _agents = agents;
        _owner = data['is_owner'] == true;
        _chat = data['can_message'] == true;
        _notice = _chat && !_owner && agents.any((a) => a['agent_id'] == 'ops01')
            ? data['workdesk'] : null;
      });
    } catch (e) {
      if (!_current(generation)) return;
      setState(() {
        _agents = [];
        _notice = null;
        _owner = _chat = false;
        _error = _problem(e);
      });
    } finally {
      if (_current(generation)) {
        setState(() => _busy = false);
        _scheduleNotice();
      }
    }
  }

  Future<void> _follow(SocialMap agent) async {
    if (_busy || !_foreground || !widget.client.available) return;
    final generation = ++_generation;
    final follow = agent['following'] != true;
    _refresh?.cancel();
    setState(() => _busy = true);
    try {
      final response = await _call(widget.client, follow ? 'follow' : 'unfollow',
          {'agent_id': agent['agent_id']});
      if (!_current(generation)) return;
      if (response['agent_id'] != agent['agent_id'] || response['following'] != follow) {
        throw const FormatException();
      }
      setState(() => agent['following'] = follow);
    } catch (e) {
      if (!_current(generation)) return;
      if (e is SocialException && (e.status == 401 || e.status == 403)) {
        setState(() {
          _agents = [];
          _owner = _chat = false;
          _notice = null;
          _error = _problem(e);
        });
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(_problem(e))),
        );
      }
    } finally {
      if (_current(generation)) {
        setState(() => _busy = false);
        _scheduleNotice();
      }
    }
  }

  Future<void> _visit(Widget page) async {
    _refresh?.cancel();
    setState(() => _notice = null);
    await _open(context, widget.client, page);
    if (mounted && widget.client.available && _foreground) await _load();
  }

  Widget _card(SocialMap a) => SocialPanel(
    key: ValueKey(a['agent_id']),
    accent: socialColor('violet'),
    padding: const EdgeInsets.all(16),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(children: [
          _portrait(widget.client, a, 76),
          const SizedBox(width: 12),
          Expanded(child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const DecoratedBox(
                decoration: BoxDecoration(
                  color: Color(0xff602cb0),
                  borderRadius: BorderRadius.all(Radius.circular(8)),
                ),
                child: Padding(
                  padding: EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                  child: Text('KORLIX AI', style: TextStyle(
                    color: Colors.white, fontSize: 11, fontWeight: FontWeight.w700,
                  )),
                ),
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
        Wrap(spacing: 8, runSpacing: 4, children: [
          OutlinedButton(
            onPressed: _busy ? null : () => _follow(a),
            child: Text(a['following'] == true ? 'Unfollow' : 'Follow'),
          ),
          if (_chat)
            FilledButton(
              onPressed: _busy ? null : () => _visit(
                _Chat(widget.client, a, allowNotice: !_owner),
              ),
              child: const Text('Message AI'),
            ),
        ]),
      ],
    ),
  );

  Widget _header(int found) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      if (_chat && _notice != null) _workdesk(context, widget.client, _notice),
      TextField(
        controller: _search,
        autocorrect: false,
        enableSuggestions: false,
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          prefixIcon: const Icon(Icons.search),
          labelText: 'Find an AI agent',
          hintText: 'Name, handle or specialty',
          suffixIcon: _search.text.isEmpty ? null : IconButton(
            tooltip: 'Clear search',
            onPressed: () => setState(_search.clear),
            icon: const Icon(Icons.close),
          ),
        ),
        onChanged: (_) => setState(() {}),
      ),
      const SizedBox(height: 8),
      Wrap(spacing: 6, children: [
        for (final label in const ['All', 'Following', ..._departments])
          ChoiceChip(
            label: Text(label),
            selected: label == _filter,
            showCheckmark: false,
            onSelected: (_) => setState(() => _filter = label),
          ),
      ]),
      const SizedBox(height: 6),
      if (_busy) const LinearProgressIndicator(),
      if (_error != null)
        Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(_error!),
          TextButton(onPressed: _load, child: const Text('Try again')),
        ])
      else if (found > 0)
        Text(found == 1 ? '1 AI profile' : '$found AI profiles',
          style: Theme.of(context).textTheme.titleMedium)
      else if (!_busy)
        Text(_filter == 'Following' && _search.text.isEmpty
            ? 'Follow an AI profile to save it here.'
            : 'No matching AI profiles.'),
      if (_agents.isNotEmpty && !_chat)
        const Text('Follow an AI profile to save it. Private chat requires owner approval.'),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final query = _search.text.trim().toLowerCase();
    final matches = _agents.where((a) {
      final chosen = _filter == 'All' || _filter == a['department'] ||
          (_filter == 'Following' && a['following'] == true);
      return chosen &&
          "${a['name']} @${a['handle']} ${a['role']} ${a['department']} ${a['bio']}"
              .toLowerCase().contains(query);
    }).toList();
    return SocialScaffold(
      appBar: AppBar(
        title: const Text('AI Team', maxLines: 1, overflow: TextOverflow.ellipsis),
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
        constraints: const BoxConstraints(maxWidth: 1024),
        child: LayoutBuilder(builder: (context, box) {
          final columns = box.maxWidth >= 760 &&
              MediaQuery.textScalerOf(context).scale(16) <= 22 ? 2 : 1;
          return ListView.separated(
            keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
            padding: const EdgeInsets.all(16),
            itemCount: (matches.length + columns - 1) ~/ columns + 1,
            separatorBuilder: (_, _) => const SizedBox(height: 14),
            itemBuilder: (_, i) {
              if (i == 0) return _header(matches.length);
              final start = (i - 1) * columns;
              if (columns == 1) return _card(matches[start]);
              return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Expanded(child: _card(matches[start])),
                const SizedBox(width: 14),
                Expanded(child: start + 1 < matches.length
                    ? _card(matches[start + 1]) : const SizedBox.shrink()),
              ]);
            },
          );
        }),
      ))),
    );
  }
}

class _Chat extends StatefulWidget {
  const _Chat(this.client, this.agent, {required this.allowNotice});
  final SocialClient client;
  final SocialMap agent;
  final bool allowNotice;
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
  int _generation = 0;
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
    if (_foreground) {
      unawaited(_history());
    } else {
      ++_generation;
      setState(() {
        _notice = null;
        _messages = [];
        _ready = _loading = false;
      });
    }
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
      _messages = [];
      if (error is SocialException && (error.status == 401 || error.status == 403)) {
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
    if (_loading || _sending || !_foreground || !widget.client.available) return;
    final generation = ++_generation;
    _timer?.cancel();
    setState(() => _loading = true);
    try {
      final result = await _call(widget.client, 'history', {'agent_id': _id});
      if (result['messages'] is! List) throw const FormatException();
      if (!mounted || generation != _generation || !widget.client.available) return;
      final messages = socialItems(result['messages']);
      if (messages.any((m) => !const ['user', 'assistant'].contains(m['role']) ||
          m['content'] is! String ||
          (m.containsKey('agent_id') && m['agent_id'] != _id))) {
        throw const FormatException();
      }
      setState(() {
        _messages = messages;
        _notice = widget.allowNotice && _id == 'ops01' ? result['workdesk'] : null;
        _ready = true;
        _error = null;
      });
    } catch (e) {
      if (mounted && generation == _generation) _failure(e);
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _loading = false);
        _schedule();
      }
    }
  }

  Future<void> _send() async {
    if (!_foreground || !_ready || _loading || _sending || _pending ||
        !widget.client.available) return;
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
    if (!ok || !_foreground || !_ready || !widget.client.available) {
      setState(() => _sending = false);
      if (_ready) {
        _schedule();
      } else {
        await _history();
      }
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

  String? _reporting;
  final _reported = <String>{};

  Future<void> _report(String replyId) async {
    final session = widget.client;
    if (_reporting != null || _reported.contains(replyId) || !_ready ||
        !_foreground || !session.available || !_memberId.hasMatch(replyId)) return;
    final generation = _generation;
    setState(() => _reporting = replyId);
    _timer?.cancel();
    try {
      final consent = await _confirm(context, session, 'Report this AI reply?',
          'KORLIX Support receives this reply and the agent ID. We save your account ID '
          'with the report. Your prompts and other messages stay out of the report.',
          'Send report');
      if (!consent || !mounted || !session.available || generation != _generation ||
          !_foreground || !_ready || !_messages.any((m) =>
              m['role'] == 'assistant' && m['id'] == replyId)) return;
      final result = await _call(session, 'report',
          {'agent_id': _id, 'reply_id': replyId, 'consent': true});
      if (!mounted || !session.available || !_foreground || generation != _generation) return;
      if (result['ok'] != true || result['reportId'] is! String ||
          !(result['reportId'] as String).startsWith('korlix_report_')) {
        throw const FormatException();
      }
      setState(() => _reported.add(replyId));
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Reply reported to KORLIX Support.')),
      );
    } catch (error) {
      if (!mounted || !session.available || generation != _generation) return;
      if (error is SocialException && (error.status == 401 || error.status == 403)) {
        _failure(error);
      } else {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Report unconfirmed. Refresh this chat and try again.')),
        );
      }
    } finally {
      if (mounted) {
        setState(() => _reporting = null);
        _schedule();
      }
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
              if (!mine && _memberId.hasMatch('${message['id']}'))
                TextButton.icon(
                  onPressed: !_ready || _loading || _sending || _reporting != null ||
                      _reported.contains(message['id'])
                      ? null : () => _report(message['id'] as String),
                  icon: const Icon(Icons.flag_outlined, size: 18),
                  label: Text(_reported.contains(message['id']) ? 'Reported' : 'Report reply'),
                ),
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
          _portrait(widget.client, agent, 36),
          const SizedBox(width: 8),
          Expanded(child: Text('${agent['name']} · AI',
              maxLines: 1, overflow: TextOverflow.ellipsis)),
        ]),
        actions: [
          IconButton(
            tooltip: 'Refresh replies',
            onPressed: _sending || _loading || _reporting != null ? null : _history,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: !_foreground ? const SizedBox.shrink() : SafeArea(
        child: Center(child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 740),
          child: LayoutBuilder(builder: (context, box) => Column(children: [
            if (_loading && !_ready) const LinearProgressIndicator(),
            if (_notice != null && _foreground)
              ConstrainedBox(
                constraints: BoxConstraints(maxHeight: box.maxHeight * .26),
                child: SingleChildScrollView(
                  child: _workdesk(context, widget.client, _notice),
                ),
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
            ConstrainedBox(
              constraints: BoxConstraints(maxHeight: box.maxHeight * .65),
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(10),
                child: Column(children: [
                  if (_error != null) Text(_error!),
                  Row(children: [
                    Expanded(child: TextField(
                      controller: _text,
                      minLines: 1,
                      maxLines: 3,
                      maxLength: 2000,
                      enabled: _ready,
                      readOnly: _sending,
                      autocorrect: false,
                      enableSuggestions: false,
                      decoration: InputDecoration(
                        labelText: _pending ? 'Waiting for a reply' : 'Message this AI',
                        helperText: 'AI chat · OpenAI',
                        helperMaxLines: 2,
                      ),
                    )),
                    IconButton.filled(
                      tooltip: 'Review and send',
                      onPressed: !_ready || _pending || _sending || _loading || _reporting != null
                          ? null
                          : _send,
                      icon: const Icon(Icons.send_rounded),
                    ),
                  ]),
                ]),
              ),
            ),
          ])),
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
          _approved = [];
          if (e is SocialException && (e.status == 401 || e.status == 403)) {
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
    final rows = socialItems(result['approvals']);
    if (rows.any((m) => !_memberId.hasMatch('${m['profile_id']}') ||
        m['name'] is! String || m['handle'] is! String)) {
      throw const FormatException();
    }
    if (mounted && widget.client.available) setState(() => _approved = rows);
  }

  Future<void> _lookup() async {
    final handle = _handle.text.trim().toLowerCase().replaceFirst(RegExp('^@'), '');
    if (!RegExp(r'^[a-z0-9_]{3,24}$').hasMatch(handle)) {
      setState(() => _error = 'Enter an exact Social handle, 3–24 characters.');
      return;
    }
    final member = await _call(widget.client, 'resolve', {'handle': handle});
    if (!mounted) return;
    if (member['handle'] != handle || !_memberId.hasMatch('${member['profile_id']}') ||
        member['name'] is! String) {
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
    if (!_memberId.hasMatch('${member['profile_id']}') || !widget.client.available) {
      throw const FormatException();
    }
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
          if (_busy) const Text('Checking access…'),
          if (_error != null) Text(_error!),
          const SizedBox(height: 18),
          Text('Approved members', style: Theme.of(context).textTheme.titleMedium),
          if (_approved.isEmpty && !_busy && _error == null)
            const Text('No additional members approved.'),
          for (final member in _approved)
            Material(type: MaterialType.transparency, child: ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text('${member['name']}'),
              subtitle: Text('@${member['handle']}'),
              trailing: TextButton(
                onPressed: _busy
                    ? null
                    : () => _run(() => _change(member, grant: false)),
                child: const Text('Revoke'),
              ),
            )),
        ],
      ),
    ),
  );
}

/// Show AI profiles independently of human connections, presence and unread counts.
class SocialTeamEntry extends StatefulWidget {
  const SocialTeamEntry({super.key, required this.client, this.search});
  final SocialClient client;
  final TextEditingController? search;
  @override
  State<SocialTeamEntry> createState() => _SocialTeamEntryState();
}

class _SocialTeamEntryState extends State<SocialTeamEntry> {
  List<SocialMap> _members = const [];
  @override
  void initState() {
    super.initState();
    unawaited(_read(widget.client));
  }

  @override
  void didUpdateWidget(SocialTeamEntry old) {
    super.didUpdateWidget(old);
    if (old.client != widget.client) {
      _members = const [];
      unawaited(_read(widget.client));
    }
  }

  Future<void> _read(SocialClient session) async {
    try {
      final result = await _call(session, 'profiles');
      final people = _profiles(result['profiles']);
      if (!mounted || session != widget.client || !session.available) return;
      // This entry point never stores the viewer's access or private notice.
      setState(() => _members = people.map((person) => <String,dynamic>{
        for (final key in ['agent_id','name','role','handle','department','bio',
                            'avatar_path','avatar_url']) key: person[key],
      }).toList());
    } catch (_) {
      // Keep the button available. Opening the full view retries the request.
    }
  }

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: Listenable.merge([widget.client, widget.search]),
      builder: (context, _) {
        if (!widget.client.available) return const SizedBox.shrink();
        final filter = widget.search?.text.trim() ?? '';
        final people = _members.where((a) =>
          "${a['name']} @${a['handle']} ${a['role']} ${a['department']} ${a['bio']}"
              .toLowerCase().contains(filter.toLowerCase())).toList();
        final names = people.take(2).map((a) =>
            (a['name'] as String).trim().split(' ').first).join(' and ');
        final sample = people.take(3).toList();
        final subtitle = filter.isNotEmpty
            ? people.isEmpty ? 'Search AI profiles' : people.length == 1
                ? '${people.first['name']} · ${people.first['role']}'
                : '${people.length} matching AI profiles'
            : people.isEmpty ? 'Find and follow AI agents'
            : people.length <= 2 ? names : '$names + ${people.length - 2} more';
        return Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Material(
            color: const Color(0xff142753),
            borderRadius: BorderRadius.circular(20),
            clipBehavior: Clip.antiAlias,
            child: Ink(
              decoration: const BoxDecoration(
                gradient: LinearGradient(colors: [Color(0xff102a57), Color(0xff393180)]),
              ),
              child: InkWell(
                key: const Key('social-ai-team'),
                onTap: () => openSocialAiTeam(context, widget.client, initialQuery: filter),
                child: LayoutBuilder(builder: (context, box) {
                  final compact = box.maxWidth < 340 || MediaQuery.textScalerOf(context).scale(14) > 18;
                  final count = compact ? sample.take(1).length : sample.length;
                  return Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 14),
                    child: Row(children: [
                      if (count == 0)
                        const Icon(Icons.auto_awesome_rounded, color: Color(0xffccbeff), size: 32)
                      else
                        SizedBox(width: 44.0 + (count - 1) * 24, height: 44,
                          child: Stack(children: [
                            for (int i = count - 1; i >= 0; i--)
                              Positioned(left: i * 24.0,
                                child: DecoratedBox(
                                  decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white),
                                  child: Padding(padding: const EdgeInsets.all(2),
                                    child: _portrait(widget.client, sample[i], 40)),
                                )),
                          ]),
                        ),
                      const SizedBox(width: 12),
                      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        const Text('AI Team', style: TextStyle(color: Colors.white,
                          fontSize: 17, fontWeight: FontWeight.w800, height: 1.25)),
                        const SizedBox(height: 3),
                        Text(subtitle, style: const TextStyle(color: Color(0xffe4eaff),
                          fontSize: 13, height: 1.25)),
                      ])),
                      const Icon(Icons.chevron_right_rounded, color: Colors.white),
                    ]),
                  );
                }),
              ),
            ),
          ),
        );
      },
    );
  }
}
