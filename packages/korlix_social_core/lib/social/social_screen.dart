import 'social_appearance.dart';

import 'dart:async';

import 'package:flutter/material.dart';

import '../theme/korlix_theme.dart';
import '../theme/korlix_action_button.dart';
import 'social_client.dart';
import 'social_alert_scope.dart';
import 'social_notifications.dart';
import 'social_presence_button.dart';
import 'social_design.dart';
import 'social_messenger_inbox.dart';
import 'social_forms.dart';
import 'social_threads.dart';
import 'social_wall.dart';
import 'social_call_screen.dart';
import 'social_albums.dart';
import 'social_call_controller.dart';
import 'social_groups.dart';
import 'social_invite_screen.dart';
import 'social_notification_settings.dart';
import 'social_online_settings.dart';
import 'social_call_history.dart';
import 'social_discover.dart';
import 'domino/domino_screen.dart';

class SocialScreen extends StatefulWidget {
  const SocialScreen({
    super.key,
    required this.client,
    this.initialConversation,
    this.initialGroupChat = false,
    this.messengerMode = false,
    this.onOpenAccount,
    this.bubbleMode = false,
    this.ownsClient = true,
    this.onOpenMain,
  });
  final SocialClient client;
  final SocialMap? initialConversation;
  final bool initialGroupChat;
  final bool messengerMode, bubbleMode, ownsClient;
  final void Function(SocialMap peer, bool group)? onOpenMain;
  final VoidCallback? onOpenAccount;
  @override
  State<SocialScreen> createState() => _SocialScreenState();
}

class _SocialScreenState extends State<SocialScreen>
    with WidgetsBindingObserver {
  final _search = TextEditingController();
  final _scroll = ScrollController();
  SocialMap? _profile;
  List<SocialMap> _categories = [], _items = [];
  String? _category, _error;
  String _connectionFilter = 'all', _wallFeed = 'following';
  bool _initialized = false,
      _loading = false,
      _mutating = false,
      _more = false,
      _online = false,
      _foreground = true,
      _moderator = false,
      _wallModerator = false,
      _denied = false;
  int _tab = 4, _offset = 0, _generation = 0;
  List<int> get _tabOrder =>
      widget.messengerMode ? const [1, 3, 0] : const [4, 0, 1, 2, 3];
  Timer? _poll, _heartbeat, _debounce;
  Timer? _calls;
  SocialNotifications? _notifications;
  bool _changingPresence = false;
  bool? _fallbackOnline;
  bool _fallbackPresenceFailed = false;
  Future<void>? _pendingFallbackPresence;
  int _missedCallCount = 0;
  bool _checkingCalls = false, _callOpen = false;
  bool _initialConversationOpened = false;
  SocialClient get client => widget.client;
  @override
  void initState() {
    super.initState();
    if (widget.messengerMode) {
      _tab = 1;
      _connectionFilter = 'accepted';
    }
    if (widget.initialConversation != null) {
      _tab = widget.initialGroupChat ? 3 : 1;
    }
    WidgetsBinding.instance.addObserver(this);
    client.addListener(_access);
    unawaited(_initialize());
    _poll = Timer.periodic(const Duration(seconds: 15), (_) {
      if (_foreground &&
          _profile != null &&
          !_loading &&
          !_mutating &&
          _offset == 0 &&
          ModalRoute.of(context)?.isCurrent == true) {
        unawaited(_load(quiet: true));
      }
    });
    _heartbeat = Timer.periodic(
      const Duration(seconds: 30),
      (_) => _presence(),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final notifications = SocialAlertScope.maybeOf(context)?.notifications;
    if (!identical(notifications, _notifications)) {
      _notifications?.removeListener(_callCountsChanged);
      _notifications = notifications;
      _notifications?.addListener(_callCountsChanged);
    }
    if (_notifications != null || widget.bubbleMode) {
      _calls?.cancel();
      _calls = null;
    } else {
      // Standalone Social routes retain incoming calls without an app host.
      _calls ??= Timer.periodic(
        const Duration(seconds: 3),
        (_) => unawaited(_incomingCall()),
      );
    }
  }

  void _callCountsChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _openCallHistory() async {
    await Navigator.of(context).push(
      SocialPageRoute<void>(
        builder: (_) => SocialCallHistory(
          client: client,
          onCall: (peer, video) => _openCall(peer, video),
        ),
      ),
    );
    if (!mounted || !client.available) return;
    if (_notifications != null) {
      await _notifications!.refreshCallsAfterHistory();
    } else {
      await _incomingCall();
    }
  }

  void _access() {
    if (!client.available && mounted) {
      _generation++;
      setState(() {
        _denied = true;
        _profile = null;
        _items = [];
        _missedCallCount = 0;
        _error = null;
      });
    }
  }

  void _presence({bool refreshHosted = false}) {
    if (_profile == null || !client.available || !_foreground) return;
    final notifications = _notifications;
    if (notifications != null) {
      if (refreshHosted) unawaited(notifications.refreshPresence());
      return;
    }
    if (!_changingPresence) {
      _pendingFallbackPresence ??= _refreshFallbackPresence();
    }
  }

  Future<void> _refreshFallbackPresence() async {
    try {
      final response = await client.post('presence', {'active': true});
      if (mounted && client.available && _profile != null) {
        setState(() {
          _fallbackOnline = response['online'] as bool?;
          _fallbackPresenceFailed = response['online'] is! bool;
          if (response['show_online'] is bool) {
            _profile!['show_online'] = response['show_online'];
          }
        });
      }
    } catch (_) {
      if (mounted) {
        setState(() {
          _fallbackOnline = null;
          _fallbackPresenceFailed = true;
        });
      }
    } finally {
      _pendingFallbackPresence = null;
    }
  }

  Future<void> _changePresence(bool visible) async {
    if (_changingPresence || _profile == null || !client.available) return;
    setState(() => _changingPresence = true);
    try {
      if (_notifications != null) {
        await _notifications!.setPresenceVisibility(visible);
      } else {
        await _pendingFallbackPresence;
        if (!mounted || !client.available) return;
        final response = await client.post('presence', {
          'active': _foreground,
          'show_online': visible,
        });
        if (response['ok'] != true ||
            response['show_online'] != visible ||
            response['online'] is! bool) {
          throw StateError('Status change was not confirmed.');
        }
        _fallbackOnline = response['online'] as bool;
        _fallbackPresenceFailed = false;
      }
      if (!mounted || !client.available || _profile == null) return;
      setState(() => _profile!['show_online'] = visible);
      unawaited(_load(quiet: true));
    } catch (_) {
      if (mounted && client.available) {
        setState(() {
          _fallbackOnline = null;
          _fallbackPresenceFailed = true;
        });
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'We could not confirm your status change. Check your connection and retry.',
            ),
          ),
        );
      }
    } finally {
      if (mounted) setState(() => _changingPresence = false);
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _foreground = state == AppLifecycleState.resumed;
    _presence();
  }

  @override
  void dispose() {
    _poll?.cancel();
    _heartbeat?.cancel();
    _debounce?.cancel();
    _calls?.cancel();
    _notifications?.removeListener(_callCountsChanged);
    WidgetsBinding.instance.removeObserver(this);
    client.removeListener(_access);
    if (widget.ownsClient) client.dispose();
    _search.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _incomingCall() async {
    if (widget.bubbleMode ||
        _notifications != null ||
        _checkingCalls ||
        _callOpen ||
        !_foreground ||
        _profile == null ||
        !client.available) {
      return;
    }
    _checkingCalls = true;
    try {
      final r = await client.get('call_inbox', {'device': client.callDevice});
      if (!mounted ||
          _notifications != null ||
          _callOpen ||
          !_foreground ||
          !client.available) {
        return;
      }
      final missed = socialCallCount(r['missed_count']);
      if (missed != _missedCallCount) setState(() => _missedCallCount = missed);
      if (r['call'] == null) return;
      final incoming = socialMap(r['call']);
      unawaited(
        _openCall(
          socialMap(incoming['peer']),
          incoming['mode'] == 'video',
          incoming: incoming,
        ),
      );
    } catch (_) {
      /* Existing Social stays usable during a temporary call outage. */
    } finally {
      _checkingCalls = false;
    }
  }

  Future<void> _openCall(
    SocialMap peer,
    bool video, {
    SocialMap? incoming,
  }) async {
    if (_callOpen || !client.available || !mounted) return;
    if (widget.bubbleMode) {
      widget.onOpenMain?.call(peer, false);
      return;
    }
    final hostedCalls = SocialAlertScope.maybeOf(context)?.calls;
    if (hostedCalls != null) {
      await hostedCalls.start(peer, video, incoming: incoming);
      return;
    }
    final sessionClient = client;
    final notifications = _notifications;
    if (notifications != null && !notifications.beginCall()) return;
    final alertClient = notifications?.client;
    _callOpen = true;
    SocialCallMedia? media;
    try {
      media = SocialCallMedia();
      // Unlock playback in the outgoing call button's gesture, before routing or
      // authentication/network awaits. Incoming calls still wait for Answer.
      if (incoming == null) unawaited(media.audio.activate());
      await Navigator.push(
        context,
        SocialPageRoute(
          builder: (_) => SocialCallScreen(
            client: sessionClient,
            peer: peer,
            video: video,
            incoming: incoming,
            media: media,
          ),
        ),
      );
    } finally {
      try {
        await media?.close();
      } finally {
        _callOpen = false;
        if (notifications != null &&
            alertClient != null &&
            identical(notifications.client, alertClient) &&
            alertClient.available) {
          notifications.endCall();
        }
      }
    }
  }

  Future<void> _initialize() async {
    setState(() => _loading = true);
    try {
      final r = await client.get('bootstrap', {
        if (!widget.messengerMode) 'wall_controls': true,
      });
      if (!mounted || _denied) return;
      setState(() {
        _profile = r['profile'] == null ? null : socialMap(r['profile']);
        _categories = socialItems(r['categories']);
        _moderator = r['moderator'] == true;
        _wallModerator = r['can_moderate_wall'] == true;
        _initialized = true;
        _error = null;
      });
      if (_profile != null) {
        _presence(refreshHosted: true);
        await _load();
        if (mounted &&
            !_denied &&
            !_initialConversationOpened &&
            widget.initialConversation != null) {
          _initialConversationOpened = true;
          unawaited(
            widget.initialGroupChat
                ? _openGroup(widget.initialConversation!)
                : _chat(widget.initialConversation!),
          );
        }
      }
    } catch (e) {
      if (mounted && !_denied) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _inviteFriends() async {
    if (_profile == null || !client.available || !mounted) return;
    await Navigator.of(context).push(
      SocialPageRoute<void>(
        builder: (_) => SocialInviteScreen(
          client: client,
          handle: '${_profile!['handle'] ?? ''}',
        ),
      ),
    );
  }

  Future<void> _load({bool quiet = false, bool next = false}) async {
    if (_profile == null || _denied) return;
    final generation = ++_generation,
        offset = next ? _offset + (_tab == 2 || _tab == 4 ? 20 : 40) : 0;
    if (!quiet) setState(() => _loading = true);
    try {
      final results = await Future.wait([
        client.get(
          _tab == 4
              ? 'wall'
              : _tab == 0
              ? 'members'
              : _tab == 1
              ? widget.messengerMode && _connectionFilter != 'pending'
                    ? 'messenger_inbox'
                    : 'connections'
              : _tab == 2
              ? 'topics'
              : 'groups',
          {
            'offset': offset,
            'q': _search.text.trim(),
            if (_tab == 4) 'feed': _wallFeed,
            if (_tab == 0) 'online': _online,
            if (_tab == 1) 'state': _connectionFilter,
            if (_tab == 1 && widget.messengerMode)
              'filter': _connectionFilter == 'unread' ? 'unread' : 'all',
            if (_tab == 2 && _category != null) 'category': _category,
          },
        ),
        client.get('member', {'peer': _profile!['id']}),
      ]);
      final r = results.first;
      if (!mounted || generation != _generation || _denied) return;
      final items = socialItems(r['items']),
          size = _tab == 2 || _tab == 4 ? 20 : 40;
      setState(() {
        final updatedProfile = socialMap(results.last['profile']);
        if (updatedProfile['id'] == _profile?['id']) _profile = updatedProfile;
        _items = <String, SocialMap>{
          if (next)
            for (final item in _items) '${item['id']}': item,
          for (final item in items.take(size)) '${item['id']}': item,
        }.values.toList();
        _more = items.length > size;
        _offset = offset;
        _error = null;
      });
    } catch (e) {
      if (mounted && generation == _generation && !_denied) {
        setState(() {
          _error = '$e';
          if (e is SocialException && [401, 403, 404].contains(e.status)) {
            _items = [];
            _more = false;
          } else {
            // Do not keep sharing activity after a refresh cannot confirm
            // current visibility settings.
            _items = [
              for (final item in _items)
                {
                  ...item,
                  'online': null,
                  'last_login_at': null,
                  if (item['profile'] is Map)
                    'profile': {
                      ...socialMap(item['profile']),
                      'online': null,
                      'last_login_at': null,
                    },
                  if (item['author'] is Map)
                    'author': {
                      ...socialMap(item['author']),
                      'online': null,
                      'last_login_at': null,
                    },
                },
            ];
          }
        });
      }
    } finally {
      if (mounted && generation == _generation) {
        setState(() => _loading = false);
      }
    }
  }

  void _switch(int tab) {
    if (_tab == tab) return;
    ScaffoldMessenger.of(context).removeCurrentSnackBar();
    _debounce?.cancel();
    setState(() {
      _tab = tab;
      _search.clear();
      _items = [];
      _offset = 0;
      _more = false;
      _error = null;
    });
    if (_scroll.hasClients) _scroll.jumpTo(0);
    unawaited(_load());
  }

  Future<void> _profileWall(SocialMap member) async {
    final me = _profile;
    if (me == null || _denied) return;
    await Navigator.push(
      context,
      SocialPageRoute(
        builder: (_) => SocialProfileWallScreen(
          client: client,
          me: me,
          member: member,
          categories: _categories,
          onChat: _chat,
          onBlocked: _hideMember,
          onConnectionRemoved: _hideMember,
          onProfileChanged: (profile) {
            if (mounted && !_denied) {
              setState(() => _profile = profile);
            }
          },
        ),
      ),
    );
    if (mounted && !_denied) await _load();
  }

  Future<void> _composeWall() async {
    final id = await Navigator.push<String>(
      context,
      SocialPageRoute(
        builder: (_) => SocialComposeTopic(
          client: client,
          categories: _categories,
          wall: true,
        ),
      ),
    );
    if (mounted && !_denied && id != null) await _topic(id);
  }

  Future<void> _albums(SocialMap member, {bool owned = false}) async {
    await Navigator.push(
      context,
      SocialPageRoute(
        builder: (_) =>
            SocialAlbumsScreen(client: client, profile: member, owned: owned),
      ),
    );
  }

  Future<void> _editProfile() async {
    final result = await Navigator.push<SocialMap>(
      context,
      SocialPageRoute(
        builder: (_) => SocialProfileForm(client: client, profile: _profile),
      ),
    );
    if (!mounted || _denied) return;
    if (result != null) {
      setState(() => _profile = result);
      _presence(refreshHosted: true);
      await _load();
    }
  }

  void _completeMessengerProfile(SocialMap profile) {
    if (!mounted || _denied || !client.available) return;
    setState(() => _profile = profile);
    _presence(refreshHosted: true);
    unawaited(_load());
  }

  void _hideMember(String id) {
    if (!mounted) return;
    _generation++;
    setState(() {
      _items = _items
          .where(
            (item) => item['id'] != id && socialMap(item['author'])['id'] != id,
          )
          .toList();
      _loading = false;
    });
  }

  Future<void> _memberAction(String action, SocialMap p) async {
    if (action == 'online_alert') {
      await Navigator.of(context).push(
        SocialPageRoute<void>(
          builder: (_) => SocialOnlineSettings(client: client, peer: p),
        ),
      );
      return;
    }
    if (action == 'notifications') {
      await Navigator.of(context).push(
        SocialPageRoute<void>(
          builder: (_) => SocialNotificationSettings(client: client),
        ),
      );
      return;
    }
    if (action == 'report') {
      final sent = await socialReport(context, client, 'member', p['id']);
      if (mounted && sent) {
        socialNotice(context, 'Report submitted for review.');
      }
      return;
    }
    if (action == 'block' &&
        !await socialConfirm(
          context,
          'Block ${p['name']}?',
          'This removes your connection and prevents messages and follow requests. Your wall posts, profiles and forum content will be hidden from each other.',
          action: 'Block member',
        )) {
      return;
    }
    if (!mounted) return;
    if (action == 'remove' &&
        !await socialConfirm(
          context,
          p['connection'] == 'accepted'
              ? 'Remove connection?'
              : 'Cancel follow request?',
          'Messaging will require a newly accepted follow request.',
          action: 'Remove',
        )) {
      return;
    }
    if (!mounted || _mutating) return;
    setState(() => _mutating = true);
    try {
      await client.post(action, {'peer': p['id']});
      if (mounted && !_denied) {
        if (action == 'block' || action == 'remove') {
          _hideMember('${p['id']}');
        }
        socialNotice(context, switch (action) {
          'request' => 'Follow request sent.',
          'accept' => 'Connected. You can now message each other.',
          'decline' => 'Request declined.',
          'block' => 'Member blocked.',
          _ => 'Connection updated.',
        });
        await _load();
      }
    } catch (e) {
      if (mounted && !_denied) socialNotice(context, e);
    } finally {
      if (mounted) setState(() => _mutating = false);
    }
  }

  Future<void> _chat(SocialMap p) async {
    final me = _profile;
    if (me == null) return;
    ScaffoldMessenger.of(context).removeCurrentSnackBar();
    await Navigator.push(
      context,
      SocialPageRoute(
        builder: (_) => SocialChatScreen(
          client: client,
          me: me,
          peer: p,
          onCall: (video) => _openCall(p, video),
          bubbleMode: widget.bubbleMode,
        ),
      ),
    );
    if (mounted && !_denied) await _load();
  }

  Future<void> _topic(String id) async {
    final me = _profile;
    if (me == null) return;
    ScaffoldMessenger.of(context).removeCurrentSnackBar();
    await Navigator.push(
      context,
      SocialPageRoute(
        builder: (_) => SocialTopicScreen(
          client: client,
          me: me,
          id: id,
          categories: _categories,
        ),
      ),
    );
    if (mounted && !_denied) await _load();
  }

  Future<void> _compose() async {
    final id = await Navigator.push<String>(
      context,
      SocialPageRoute(
        builder: (_) => SocialComposeTopic(
          client: client,
          categories: _categories,
          category: _category,
        ),
      ),
    );
    if (mounted && !_denied && id != null) await _topic(id);
  }

  Future<void> _manage(String action) async {
    await Navigator.push(
      context,
      SocialPageRoute(
        builder: (_) => SocialManagementScreen(client: client, action: action),
      ),
    );
    if (mounted && !_denied) await _load();
  }

  Future<void> _createGroup() async {
    final group = await Navigator.push<SocialMap>(
      context,
      SocialPageRoute(builder: (_) => SocialGroupInvite(client: client)),
    );
    if (!mounted || _denied || group == null) return;
    await _openGroup(group);
  }

  Future<void> _openDominoes() async {
    if (_profile == null || _denied || _callOpen) return;
    _callOpen = true;
    try {
      await Navigator.push(
        context,
        SocialPageRoute(
          builder: (_) => DominoLobby(client: client, profile: _profile!),
        ),
      );
    } finally {
      _callOpen = false;
    }
  }

  Future<void> _openGroup(SocialMap group) async {
    if (_profile == null || _denied) return;
    await socialOpenGroup(
      context,
      client,
      _profile!,
      group,
      bubbleMode: widget.bubbleMode,
    );
    if (mounted && !_denied) await _load();
  }

  Future<void> _groupInvitation(SocialMap group, bool accept) async {
    if (_mutating || _denied) return;
    setState(() => _mutating = true);
    try {
      final r = await client.post(accept ? 'group_accept' : 'group_decline', {
        'group': group['id'],
      });
      if (!mounted || _denied) return;
      if (accept) {
        await _openGroup(socialMap(r['group']));
      } else {
        await _load();
      }
    } catch (e) {
      if (mounted && !_denied) socialNotice(context, e);
    } finally {
      if (mounted) setState(() => _mutating = false);
    }
  }

  Widget _heading(String title, {Widget? trailing}) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 18),
    child: Row(
      children: [
        Expanded(
          child: Text(
            title,
            style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800),
          ),
        ),
        ?trailing,
      ],
    ),
  );
  Widget _hero() {
    final title = [
      'Find your people.',
      'Keep the conversation going.',
      'A place for every perspective.',
      'Your people. One conversation.',
      'Share your world.',
    ][_tab];
    final subtitle = [
      'Discover KORLIX members. Follow, connect and make a little room for something new.',
      'Approve a follow request to talk privately. Your connections, on your terms.',
      'Start a topic, share an idea and join conversations around the things you care about.',
      'Bring friends, family or your team together. Create a group and invite several connections at once.',
      'A wall for your thoughts. A feed for your people. Follow the stories and conversations that matter to you.',
    ][_tab];
    return SocialPanel(
      child: LayoutBuilder(
        builder: (context, c) => Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'KORLIX  /  SOCIAL',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 2.5,
                      color: korlixSkinOf(context).primary,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    title,
                    style: TextStyle(
                      fontSize: c.maxWidth > 600 ? 34 : 27,
                      fontWeight: FontWeight.w800,
                      height: 1.1,
                      letterSpacing: -.7,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    subtitle,
                    style: TextStyle(
                      height: 1.5,
                      color: korlixSkinOf(context).mutedText,
                    ),
                  ),
                  const SizedBox(height: 18),
                  KorlixActionButton(
                    label: 'Invite friends & family',
                    icon: Icons.person_add_alt_1_rounded,
                    onPressed: _inviteFriends,
                    tile:
                        c.maxWidth < 360 ||
                        MediaQuery.textScalerOf(context).scale(1) > 1.3,
                    expand: true,
                    accent: korlixSkinOf(context).secondary,
                  ),
                  const SizedBox(height: 12),
                  KorlixActionButton(
                    label: 'Dominoes · solo or friends',
                    icon: Icons.casino_outlined,
                    onPressed: _openDominoes,
                    tile:
                        c.maxWidth < 360 ||
                        MediaQuery.textScalerOf(context).scale(1) > 1.3,
                    expand: true,
                    accent: const Color(0xFF65E7C6),
                  ),
                ],
              ),
            ),
            if (c.maxWidth > 500) ...[
              const SizedBox(width: 18),
              const SocialOrbit(size: 170),
            ],
          ],
        ),
      ),
    );
  }

  Widget _searchBox() => TextField(
    controller: _search,
    onChanged: (_) {
      _debounce?.cancel();
      _debounce = Timer(const Duration(milliseconds: 350), () => _load());
    },
    decoration: InputDecoration(
      prefixIcon: const Icon(Icons.search_rounded),
      hintText: widget.messengerMode && _tab == 1
          ? 'Search conversations'
          : [
              'Search names or handles',
              'Search your connections',
              'Search topics and discussions',
              'Search your groups',
              'Search public wall posts',
            ][_tab],
      suffixIcon: IconButton(
        tooltip: 'Clear search',
        onPressed: () {
          _search.clear();
          unawaited(_load());
        },
        icon: const Icon(Icons.close_rounded),
      ),
    ),
  );
  Widget _memberCard(SocialMap p) {
    final accepted = p['connection'] == 'accepted',
        pending = p['connection'] == 'pending',
        incoming = p['incoming'] == true;
    return SocialPanel(
      accent: socialColor(p['color']),
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              SocialAvatar(member: p),
              const Spacer(),
              PopupMenuButton<String>(
                tooltip: 'Member options',
                onSelected: (a) => _memberAction(a, p),
                itemBuilder: (_) => [
                  if (widget.messengerMode)
                    const PopupMenuItem(
                      value: 'invite',
                      child: Text('Invite friends & family'),
                    ),
                  if (accepted)
                    const PopupMenuItem(
                      value: 'online_alert',
                      child: Text('Notify when online'),
                    ),
                  const PopupMenuItem(
                    value: 'calls',
                    child: Text('Call history'),
                  ),
                  const PopupMenuItem(
                    value: 'notifications',
                    child: Text('Notification settings'),
                  ),
                  if (pending || accepted)
                    PopupMenuItem(
                      value: 'remove',
                      child: Text(
                        accepted ? 'Remove connection' : 'Cancel request',
                      ),
                    ),
                  const PopupMenuItem(
                    value: 'report',
                    child: Text('Report member'),
                  ),
                  const PopupMenuItem(
                    value: 'block',
                    child: Text('Block member'),
                  ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 14),
          SocialMemberName(
            showLastLogin: true,
            member: p,
            style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 19),
          ),
          const SizedBox(height: 4),
          Text(
            '@${p['handle']}',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: korlixSkinOf(context).mutedText,
              fontSize: 12,
            ),
          ),
          if ('${p['profession'] ?? ''}'.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    Icons.work_outline_rounded,
                    size: 15,
                    color: korlixSkinOf(context).primary,
                  ),
                  const SizedBox(width: 7),
                  Expanded(
                    child: Text(
                      p['profession'],
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          const SizedBox(height: 12),
          Text(
            _tab == 1
                ? (p['last_message'] ??
                      (pending
                          ? (incoming
                                ? 'Wants to follow you'
                                : 'Waiting for approval')
                          : 'Say hello to your connection.'))
                : (p['bio']?.toString().isNotEmpty == true
                      ? p['bio']
                      : 'Open to new conversations.'),
            maxLines: 3,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              height: 1.5,
              fontSize: 13,
              color: korlixSkinOf(context).mutedText,
            ),
          ),
          if ('${p['status_caption'] ?? ''}'.trim().isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              p['status_caption'],
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontStyle: FontStyle.italic),
            ),
          ],
          const SizedBox(height: 16),
          OutlinedButton.icon(
            key: ValueKey('social-profile-${p['id']}'),
            onPressed: () => _profileWall(p),
            icon: const Icon(Icons.account_circle_outlined, size: 18),
            label: const Text('View profile & wall'),
          ),
          const SizedBox(height: 8),
          OutlinedButton.icon(
            onPressed: () => _albums(p),
            icon: const Icon(Icons.photo_library_outlined, size: 18),
            label: const Text('View photo albums'),
          ),
          const SizedBox(height: 8),
          if (accepted)
            KorlixActionButton(
              label: (p['unread'] ?? 0) > 0
                  ? 'Message · ${p['unread']} new'
                  : 'Message',
              icon: Icons.chat_bubble_outline_rounded,
              expand: true,
              size: KorlixButtonSize.compact,
              onPressed: () => _chat(p),
            )
          else if (pending && incoming) ...[
            KorlixActionButton(
              label: 'Accept follow',
              icon: Icons.person_add_alt_1_rounded,
              expand: true,
              size: KorlixButtonSize.compact,
              onPressed: _mutating ? null : () => _memberAction('accept', p),
            ),
            TextButton(
              onPressed: _mutating ? null : () => _memberAction('decline', p),
              child: const Text('Decline'),
            ),
          ] else if (pending)
            OutlinedButton.icon(
              onPressed: _mutating ? null : () => _memberAction('remove', p),
              icon: const Icon(Icons.schedule_rounded, size: 16),
              label: const Text('Requested'),
            )
          else
            KorlixActionButton(
              label: 'Follow',
              icon: Icons.person_add_alt_1_outlined,
              expand: true,
              size: KorlixButtonSize.compact,
              onPressed: _mutating ? null : () => _memberAction('request', p),
            ),
        ],
      ),
    );
  }

  Widget _grid(List<Widget> children) => LayoutBuilder(
    builder: (context, c) {
      final columns = c.maxWidth >= 900
              ? 3
              : c.maxWidth >= 550
              ? 2
              : 1,
          width = (c.maxWidth - (columns - 1) * 16) / columns;
      return Wrap(
        spacing: 16,
        runSpacing: 16,
        children: [
          for (final child in children) SizedBox(width: width, child: child),
        ],
      );
    },
  );
  Widget _forums() => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Wrap(
        spacing: 12,
        runSpacing: 12,
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (_category != null)
            TextButton.icon(
              onPressed: () {
                setState(() => _category = null);
                unawaited(_load());
              },
              icon: const Icon(Icons.arrow_back_rounded),
              label: const Text('All forums'),
            )
          else
            const Text(
              'EXPLORE YOUR INTERESTS',
              style: TextStyle(
                fontSize: 11,
                letterSpacing: 2,
                fontWeight: FontWeight.w800,
              ),
            ),
          KorlixActionButton(
            label: 'Start a topic',
            icon: Icons.add_rounded,
            onPressed: _compose,
            size: KorlixButtonSize.compact,
          ),
        ],
      ),
      const SizedBox(height: 18),
      if (_category == null) ...[
        LayoutBuilder(
          builder: (context, c) {
            final columns = c.maxWidth >= 800 ? 4 : 2,
                width = (c.maxWidth - (columns - 1) * 12) / columns;
            return Wrap(
              spacing: 12,
              runSpacing: 12,
              children: [
                for (final category in _categories)
                  SizedBox(
                    width: width,
                    child: Material(
                      color: Colors.transparent,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(24),
                        onTap: () {
                          setState(() => _category = category['id']);
                          if (_scroll.hasClients) _scroll.jumpTo(0);
                          unawaited(_load());
                        },
                        child: SocialPanel(
                          accent: socialColor(category['color']),
                          padding: const EdgeInsets.all(16),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Container(
                                width: 44,
                                height: 44,
                                decoration: BoxDecoration(
                                  borderRadius: BorderRadius.circular(14),
                                  gradient: LinearGradient(
                                    colors: [
                                      socialColor(category['color'])
                                          .withValues(alpha: .3),
                                      socialColor(category['color'])
                                          .withValues(alpha: .07),
                                    ],
                                  ),
                                  border: Border.all(
                                    color: socialColor(category['color'])
                                        .withValues(alpha: .4),
                                  ),
                                ),
                                child: Icon(
                                  socialIcon(category['id']),
                                  color: korlixSkinOf(context).isLight
                                      ? Theme.of(context).colorScheme.primary
                                      : socialColor(category['color']),
                                ),
                              ),
                              const SizedBox(height: 16),
                              Text(
                                category['name'],
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 16,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                category['description'],
                                maxLines: 3,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 12,
                                  height: 1.5,
                                  color: korlixSkinOf(context).mutedText,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            );
          },
        ),
        _heading('Latest discussions'),
      ] else
        _heading(
          _categories.where((c) => c['id'] == _category).firstOrNull?['name'] ??
              'Discussions',
        ),
      if (_items.isEmpty && !_loading && _error == null)
        const SocialEmpty(
          icon: Icons.forum_outlined,
          title: 'Make the first move.',
          body: 'No topics here yet. Start a conversation for others to join.',
        ),
      for (final t in _items)
        Padding(
          padding: const EdgeInsets.only(bottom: 14),
          child: Material(
            color: Colors.transparent,
            child: InkWell(
              borderRadius: BorderRadius.circular(26),
              onTap: () => _topic(t['id']),
              child: SocialPanel(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        SocialAvatar(
                          member: socialMap(t['author']),
                          size: 32,
                          showStatus: false,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              SocialMemberName(
                                showLastLogin: true,
                                member: socialMap(t['author']),
                                style: const TextStyle(
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                              Text(
                                socialTime(t['created_at']),
                                style: TextStyle(
                                  fontSize: 11,
                                  color: korlixSkinOf(context).mutedText,
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (t['locked'] == true)
                          const Icon(Icons.lock_outline_rounded, size: 17),
                      ],
                    ),
                    const SizedBox(height: 14),
                    Text(
                      t['title'],
                      style: const TextStyle(
                        fontSize: 21,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      t['body'],
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        height: 1.5,
                        color: korlixSkinOf(context).mutedText,
                      ),
                    ),
                    const SizedBox(height: 16),
                    Wrap(
                      spacing: 16,
                      runSpacing: 8,
                      children: [
                        Text(
                          _categories
                                  .where((c) => c['id'] == t['category'])
                                  .firstOrNull?['name'] ??
                              '',
                          style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: korlixSkinOf(context).primary,
                          ),
                        ),
                        Text(
                          '${t['reply_count']} replies',
                          style: TextStyle(
                            fontSize: 12,
                            color: korlixSkinOf(context).mutedText,
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
    ],
  );
  Widget _messengerConversation(SocialMap peer) =>
      MessengerConversationTile(peer: peer, onTap: () => _chat(peer));

  @override
  Widget build(BuildContext context) {
    if (widget.messengerMode && _initialized && !_denied && _profile == null) {
      return SocialProfileForm(
        client: client,
        messengerSetup: true,
        onOpenAccount: widget.onOpenAccount,
        onSaved: _completeMessengerProfile,
      );
    }
    return _buildSocialScreen(context);
  }

  Widget _buildSocialScreen(BuildContext context) => SocialScaffold(
    appBar: AppBar(
      bottom: _profile == null || _denied
          ? null
          : PreferredSize(
              preferredSize: const Size.fromHeight(60),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: SocialPresenceButton(
                  visible:
                      _notifications?.showOnline ??
                      (_profile!['show_online'] == true),
                  online: _notifications != null
                      ? _notifications!.presenceOnline
                      : _fallbackOnline,
                  failed:
                      _notifications?.presenceFailed ?? _fallbackPresenceFailed,
                  busy:
                      _changingPresence ||
                      (_notifications?.presenceChanging ?? false),
                  onSelected: _changePresence,
                  onRetry: () => _presence(refreshHosted: true),
                ),
              ),
            ),
      title: Text(
        widget.messengerMode
            ? (MediaQuery.sizeOf(context).width < 400
                  ? 'Messenger'
                  : 'KORLIX Messenger')
            : MediaQuery.sizeOf(context).width < 400
            ? 'Social'
            : 'KORLIX Social',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      actions: [
        if (widget.messengerMode && _profile != null)
          IconButton(
            tooltip: 'Calls',
            onPressed: _openCallHistory,
            icon: const Icon(Icons.call_outlined),
          ),
        if (widget.onOpenAccount != null)
          IconButton(
            tooltip: 'Account & help',
            onPressed: widget.onOpenAccount,
            icon: const Icon(Icons.account_circle_outlined),
          ),
        if (!widget.messengerMode) const SocialAppearanceButton(),
        if (_profile != null && !_denied && !widget.messengerMode)
          IconButton(
            tooltip: 'Invite friends & family',
            onPressed: _inviteFriends,
            icon: const Icon(Icons.person_add_alt_1_rounded),
          ),
        if (_profile == null)
          IconButton(
            tooltip: 'Refresh Social',
            onPressed: _loading
                ? null
                : () => _profile == null ? _initialize() : _load(),
            icon: const Icon(Icons.refresh_rounded),
          ),
        if (_profile != null)
          PopupMenuButton<String>(
            tooltip: 'Social settings',
            onSelected: (v) => v == 'invite'
                ? _inviteFriends()
                : v == 'refresh'
                ? _load()
                : v == 'appearance'
                ? showSocialAppearancePicker(context)
                : v == 'notifications' && widget.bubbleMode
                ? widget.onOpenAccount?.call()
                : v == 'notifications'
                ? Navigator.of(context).push(
                    SocialPageRoute<void>(
                      builder: (_) =>
                          SocialNotificationSettings(client: client),
                    ),
                  )
                : v == 'calls'
                ? _openCallHistory()
                : v == 'wall'
                ? _profileWall(_profile!)
                : v == 'profile'
                ? _editProfile()
                : v == 'albums'
                ? _albums(_profile!, owned: true)
                : _manage(v),
            itemBuilder: (_) => [
              const PopupMenuItem(
                value: 'refresh',
                child: Text('Refresh Social'),
              ),
              const PopupMenuItem(
                value: 'appearance',
                child: Text('Themes & skins'),
              ),
              const PopupMenuItem(value: 'calls', child: Text('Call history')),
              const PopupMenuItem(
                value: 'notifications',
                child: Text('Notification settings'),
              ),
              if (!widget.messengerMode)
                const PopupMenuItem(
                  value: 'wall',
                  child: Text('My profile & wall'),
                ),
              const PopupMenuItem(
                value: 'profile',
                child: Text('My Social profile'),
              ),
              if (!widget.messengerMode)
                const PopupMenuItem(
                  value: 'albums',
                  child: Text('My photo albums'),
                ),
              const PopupMenuItem(
                value: 'blocks',
                child: Text('Blocked members'),
              ),
              if (_moderator)
                const PopupMenuItem(
                  value: 'reports',
                  child: Text('Moderation reports'),
                ),
              if (!widget.messengerMode && _wallModerator)
                const PopupMenuItem(
                  value: 'wall_review',
                  child: Text('Review member walls'),
                ),
            ],
          ),
      ],
    ),
    bottomNavigationBar: _profile == null || _denied
        ? null
        : NavigationBar(
            selectedIndex: _tabOrder.indexOf(_tab),
            onDestinationSelected: (index) => _switch(_tabOrder[index]),
            labelBehavior:
                MediaQuery.sizeOf(context).width < 400 ||
                    MediaQuery.textScalerOf(context).scale(1) > 1.3
                ? NavigationDestinationLabelBehavior.onlyShowSelected
                : NavigationDestinationLabelBehavior.alwaysShow,
            destinations: widget.messengerMode
                ? const [
                    NavigationDestination(
                      icon: Icon(Icons.chat_bubble_outline_rounded),
                      selectedIcon: Icon(Icons.chat_bubble_rounded),
                      label: 'Chats',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.groups_outlined),
                      selectedIcon: Icon(Icons.groups_rounded),
                      label: 'Groups',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.people_outline_rounded),
                      selectedIcon: Icon(Icons.people_rounded),
                      label: 'People',
                    ),
                  ]
                : const [
                    NavigationDestination(
                      key: ValueKey('social-wall-tab'),
                      icon: Icon(Icons.dynamic_feed_outlined),
                      selectedIcon: Icon(Icons.dynamic_feed_rounded),
                      label: 'Wall',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.people_outline_rounded),
                      selectedIcon: Icon(Icons.people_rounded),
                      label: 'People',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.chat_bubble_outline_rounded),
                      selectedIcon: Icon(Icons.chat_bubble_rounded),
                      label: 'Messages',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.forum_outlined),
                      selectedIcon: Icon(Icons.forum_rounded),
                      label: 'Forums',
                    ),
                    NavigationDestination(
                      icon: Icon(Icons.groups_outlined),
                      selectedIcon: Icon(Icons.groups_rounded),
                      label: 'Groups',
                    ),
                  ],
          ),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 1120),
          child: RefreshIndicator(
            onRefresh: () => _profile == null ? _initialize() : _load(),
            child: ListView(
              controller: _scroll,
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.all(
                widget.messengerMode || MediaQuery.sizeOf(context).width < 430
                    ? 16
                    : 26,
              ),
              children: [
                if (_denied)
                  const SocialEmpty(
                    icon: Icons.lock_outline_rounded,
                    title: 'Sign in to join the conversation.',
                    body: 'Sign in to your KORLIX account, then reopen Social. Your previous account’s content has been cleared.',
                  )
                else if (_profile == null) ...[
                  const Center(child: SocialOrbit(size: 210)),
                  const SizedBox(height: 8),
                  Text(
                    widget.messengerMode
                        ? 'Your people.\nYour conversations.'
                        : 'More than a connection.\nA community.',
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 34,
                      fontWeight: FontWeight.w800,
                      height: 1.1,
                      letterSpacing: -1,
                    ),
                  ),
                  const SizedBox(height: 16),
                  Text(
                    widget.messengerMode
                        ? 'Set up your shared KORLIX Social profile to start chatting and calling.'
                        : 'Find your people, talk privately and explore ideas together. Welcome to KORLIX Social.',
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 16, height: 1.6),
                  ),
                  const SizedBox(height: 28),
                  if (_loading)
                    const Center(child: CircularProgressIndicator())
                  else if (_initialized)
                    KorlixActionButton(
                      label: 'Create my Social profile',
                      icon: Icons.person_add_alt_1_rounded,
                      onPressed: _editProfile,
                      expand: true,
                    ),
                  const SizedBox(height: 30),
                  for (final item in [
                    (
                      Icons.people_outline,
                      'People',
                      'Discover members and choose who you connect with.',
                    ),
                    (
                      Icons.chat_bubble_outline,
                      'Private conversations',
                      'An accepted follow request opens a two-way conversation.',
                    ),
                    if (!widget.messengerMode)
                      (
                        Icons.forum_outlined,
                        'Forums for your interests',
                        'Sports, Entertainment, Politics, Religion, Stock Market and more.',
                      ),
                  ])
                    Padding(
                      padding: const EdgeInsets.only(bottom: 14),
                      child: SocialPanel(
                        child: Row(
                          children: [
                            Icon(item.$1, size: 26),
                            const SizedBox(width: 16),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    item.$2,
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w800,
                                      fontSize: 18,
                                    ),
                                  ),
                                  const SizedBox(height: 4),
                                  Text(
                                    item.$3,
                                    style: const TextStyle(height: 1.5),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        ),
                      ),
                    ),
                ] else ...[
                  Builder(
                    builder: (context) {
                      final missed =
                          _notifications?.missedCallCount ?? _missedCallCount;
                      if (widget.messengerMode && missed == 0) {
                        return const SizedBox.shrink();
                      }
                      return Padding(
                        padding: const EdgeInsets.only(bottom: 16),
                        child: KorlixActionButton(
                          label: missed == 0
                              ? 'Call history'
                              : '$missed missed ${missed == 1 ? 'call' : 'calls'}',
                          icon: missed == 0
                              ? Icons.history_rounded
                              : Icons.call_missed_rounded,
                          accent: missed == 0
                              ? korlixSkinOf(context).primary
                              : korlixSkinOf(context).danger,
                          onPressed: _openCallHistory,
                          expand: true,
                        ),
                      );
                    },
                  ),
                  if (widget.messengerMode) ...[
                    Row(
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                _tab == 1
                                    ? 'Chats'
                                    : _tab == 3
                                    ? 'Your circles.'
                                    : 'Find your people.',
                                style: const TextStyle(
                                  fontSize: 30,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: -1,
                                ),
                              ),
                              const SizedBox(height: 6),
                              Text(
                                'Connected through KORLIX Social',
                                style: TextStyle(
                                  color: korlixSkinOf(context).mutedText,
                                ),
                              ),
                            ],
                          ),
                        ),
                        if (_tab == 1)
                          IconButton.filled(
                            tooltip: 'New conversation',
                            onPressed: () => _switch(0),
                            icon: const Icon(
                              Icons.edit_outlined,
                              color: Colors.white,
                            ),
                          ),
                      ],
                    ),
                    const SizedBox(height: 16),
                  ] else if (_tab != 4) ...[
                    SocialPanel(
                      padding: const EdgeInsets.all(14),
                      child: Row(
                        children: [
                          InkWell(
                            onTap: _editProfile,
                            borderRadius: BorderRadius.circular(36),
                            child: SocialAvatar(
                              member: _profile!,
                              size: 60,
                              showStatus: false,
                            ),
                          ),
                          const SizedBox(width: 14),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                SocialMemberName(
                                  showLastLogin: true,
                                  member: _profile!,
                                  style: const TextStyle(
                                    fontSize: 17,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                TextButton.icon(
                                  onPressed: _editProfile,
                                  icon: const Icon(
                                    Icons.add_a_photo_outlined,
                                    size: 18,
                                  ),
                                  label: Text(
                                    _profile!['avatar_url'] == null
                                        ? 'Add profile photo'
                                        : 'Change profile photo',
                                  ),
                                ),
                                TextButton.icon(
                                  onPressed: () =>
                                      _albums(_profile!, owned: true),
                                  icon: const Icon(
                                    Icons.photo_library_outlined,
                                    size: 18,
                                  ),
                                  label: const Text('My photo albums'),
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(height: 20),
                    _hero(),
                    const SizedBox(height: 22),
                  ] else ...[
                    Padding(
                      padding: const EdgeInsets.only(bottom: 18),
                      child: FilledButton.tonalIcon(
                        key: const ValueKey('social-discover'),
                        onPressed: () => Navigator.of(context).push(
                          SocialPageRoute<void>(
                            builder: (_) => SocialDiscoverScreen(
                              client: client,
                              profile: _profile!,
                            ),
                          ),
                        ),
                        icon: const Icon(Icons.explore_rounded),
                        label: const Padding(
                          padding: EdgeInsets.symmetric(vertical: 14),
                          child: Text('Discover · News & videos'),
                        ),
                      ),
                    ),
                    SocialWallComposerCard(
                      profile: _profile!,
                      onPost: _composeWall,
                      onStatus: _editProfile,
                      onProfile: () => _profileWall(_profile!),
                    ),
                    const SizedBox(height: 20),
                    Wrap(
                      spacing: 10,
                      runSpacing: 8,
                      children: [
                        for (final feed in [
                          ('following', 'Following'),
                          ('explore', 'Explore'),
                          ('mine', 'My wall'),
                        ])
                          ChoiceChip(
                            key: ValueKey('social-wall-feed-${feed.$1}'),
                            label: Text(feed.$2),
                            selected: _wallFeed == feed.$1,
                            onSelected: (_) {
                              if (_wallFeed == feed.$1) return;
                              setState(() {
                                _wallFeed = feed.$1;
                                _items = [];
                                _more = false;
                                _error = null;
                              });
                              unawaited(_load());
                            },
                          ),
                      ],
                    ),
                    const SizedBox(height: 16),
                  ],
                  _searchBox(),
                  const SizedBox(height: 18),
                  if (_tab == 0)
                    Wrap(
                      spacing: 12,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        FilterChip(
                          label: const Text('Online now'),
                          avatar: const Icon(Icons.circle, size: 10),
                          selected: _online,
                          onSelected: (v) {
                            setState(() => _online = v);
                            unawaited(_load());
                          },
                        ),
                        TextButton.icon(
                          onPressed: () {
                            _switch(1);
                            setState(() => _connectionFilter = 'pending');
                            unawaited(_load());
                          },
                          icon: const Icon(Icons.person_add_alt_outlined),
                          label: const Text('Follow requests'),
                        ),
                      ],
                    ),
                  if (_tab == 1)
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        for (final f
                            in widget.messengerMode
                                ? [
                                    ('accepted', 'All'),
                                    ('unread', 'Unread'),
                                    ('pending', 'Requests'),
                                  ]
                                : [
                                    ('all', 'All connections'),
                                    ('accepted', 'Connected'),
                                    ('pending', 'Requests'),
                                  ])
                          ChoiceChip(
                            label: Text(f.$2),
                            selected: _connectionFilter == f.$1,
                            onSelected: (_) {
                              setState(() {
                                _connectionFilter = f.$1;
                                _items = [];
                                _more = false;
                              });
                              unawaited(_load());
                            },
                          ),
                      ],
                    ),
                  if (_tab == 4) ...[
                    _heading(
                      _wallFeed == 'mine'
                          ? 'Your public wall'
                          : _wallFeed == 'explore'
                          ? 'Around KORLIX Social'
                          : 'From your people',
                    ),
                    if (_items.isEmpty && !_loading && _error == null)
                      SocialEmpty(
                        icon: Icons.dynamic_feed_outlined,
                        title: _search.text.isNotEmpty
                            ? 'No matching posts yet.'
                            : _wallFeed == 'following'
                            ? 'Your feed starts with your people.'
                            : 'Make the first post.',
                        body: _wallFeed == 'following'
                            ? 'Posts from your accepted follows and your own wall appear here. Discover people or explore public posts to get started.'
                            : 'Share a public thread and invite others into the conversation.',
                        action: _wallFeed == 'following'
                            ? TextButton(
                                onPressed: () => _switch(0),
                                child: const Text('Discover people'),
                              )
                            : null,
                      ),
                    for (final post in _items)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 16),
                        child: SocialWallPostCard(
                          post: post,
                          onOpen: () => _topic('${post['id']}'),
                          onProfile: () =>
                              _profileWall(socialMap(post['author'])),
                        ),
                      ),
                  ] else if (_tab < 2) ...[
                    if (!widget.messengerMode ||
                        _tab == 0 ||
                        _connectionFilter == 'pending')
                      _heading(
                        _tab == 0
                            ? 'People to connect with'
                            : _connectionFilter == 'pending'
                            ? 'Follow requests'
                            : widget.messengerMode
                            ? 'Your conversations'
                            : 'Your connections',
                      ),
                    if (_items.isEmpty && !_loading && _error == null)
                      SocialEmpty(
                        icon: _tab == 0
                            ? Icons.people_outline
                            : Icons.chat_bubble_outline,
                        title: _search.text.isNotEmpty
                            ? 'No matches yet.'
                            : widget.messengerMode &&
                                  _tab == 1 &&
                                  _connectionFilter == 'unread'
                            ? 'You’re all caught up.'
                            : _tab == 0
                            ? 'A community starts with you.'
                            : 'Your conversations start here.',
                        body: _tab == 0
                            ? 'Members appear here after creating their Social profile. Try another search or come back as the community grows.'
                            : widget.messengerMode &&
                                  _tab == 1 &&
                                  _connectionFilter == 'unread'
                            ? 'New messages will appear here when they arrive.'
                            : 'Find someone in People and request a follow. Once accepted, you can message each other.',
                        action: _tab == 1
                            ? TextButton(
                                onPressed: () => _switch(0),
                                child: const Text('Discover people'),
                              )
                            : null,
                      ),
                    if (widget.messengerMode &&
                        _tab == 1 &&
                        _connectionFilter != 'pending') ...[
                      const SizedBox(height: 16),
                      for (final p in _items)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 10),
                          child: _messengerConversation(p),
                        ),
                    ] else
                      _grid([for (final p in _items) _memberCard(p)]),
                  ] else if (_tab == 3) ...[
                    KorlixActionButton(
                      label: 'Create a group',
                      icon: Icons.group_add_rounded,
                      onPressed: _createGroup,
                    ),
                    _heading('Your groups & invitations'),
                    if (_items.isEmpty && !_loading && _error == null)
                      const SocialEmpty(
                        icon: Icons.groups_outlined,
                        title: 'Make space for your circle.',
                        body: 'Create a group or accept an invitation here to start chatting together.',
                      ),
                    _grid([
                      for (final g in _items)
                        SocialGroupCard(
                          group: g,
                          busy: _mutating,
                          onOpen: () => _openGroup(g),
                          onAccept: () => _groupInvitation(g, true),
                          onDecline: () => _groupInvitation(g, false),
                        ),
                    ]),
                  ] else
                    _forums(),
                ],
                if (_error != null && !_denied)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 16),
                    child: SocialPanel(
                      child: Column(
                        children: [
                          Text(
                            _error!,
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.error,
                            ),
                          ),
                          TextButton.icon(
                            onPressed: () =>
                                _profile == null ? _initialize() : _load(),
                            icon: const Icon(Icons.refresh_rounded),
                            label: const Text('Try again'),
                          ),
                        ],
                      ),
                    ),
                  ),
                if (_loading && _profile != null)
                  const Padding(
                    padding: EdgeInsets.all(24),
                    child: Center(child: CircularProgressIndicator()),
                  ),
                if (_more && !_loading)
                  Padding(
                    padding: const EdgeInsets.only(top: 20),
                    child: OutlinedButton(
                      onPressed: () => _load(next: true),
                      child: const Text('Load more'),
                    ),
                  ),
                if (_profile != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 24, bottom: 12),
                    child: Text(
                      'Community, on your terms.  •  Block and report from member menus.',
                      textAlign: TextAlign.center,
                      style: TextStyle(
                        fontSize: 12,
                        color: korlixSkinOf(context).mutedText,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
