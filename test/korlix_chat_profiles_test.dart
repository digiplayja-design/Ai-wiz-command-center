import 'package:ai_wiz_command_center/chat/chat_workspace.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets(
    'chat model selection is explicit, locked while sending and separate from image settings',
    (tester) async {
      String profile = 'astra';
      bool busy = false;
      bool image = false;
      Future<void> render() async {
        await tester.pumpWidget(
          MaterialApp(
            home: Scaffold(
              body: KorlixChatModeBar(
                imageMode: image,
                busy: busy,
                size: 'auto',
                style: 'auto',
                onModeChanged: (value) {},
                onSizeChanged: (_) {},
                onStyleChanged: (_) {},
                chatProfile: profile,
                onChatProfileChanged: (value) => profile = value,
              ),
            ),
          ),
        );
        await tester.pumpAndSettle();
      }

      await render();
      final picker = find.byKey(const ValueKey('korlix-chat-profile'));
      expect(picker, findsOneWidget);
      for (final entry in {
        'sol': 'GPT-6.2 Sol',
        'terra': 'GPT-6.1 Terra',
        'luna': 'GPT-6 Luna',
        'astra': 'GPT-6.3 Astra',
      }.entries) {
        await tester.tap(picker);
        await tester.pumpAndSettle();
        await tester.tap(find.text('${entry.value} · Max').last);
        await tester.pumpAndSettle();
        expect(profile, entry.key);
      }
      busy = true;
      await render();
      expect(
        tester.widget<DropdownButtonFormField<String>>(picker).onChanged,
        isNull,
      );
      image = true;
      await render();
      expect(picker, findsNothing);
      expect(find.text('Extra-high image quality'), findsOneWidget);
    },
  );
}
