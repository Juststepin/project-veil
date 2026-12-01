import { GameEngine } from '../src/core/GameEngine';
import type { GameEvent } from '../src/core/types';
import {
  GLITCH_DURATION_MS,
  PerceptionService,
  getPerceptionMode,
  getVeilStatusLabel,
} from '../src/perception/PerceptionService';

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
    );
  }
}

const ps = new PerceptionService();

const tests: Array<{ name: string; run: () => void }> = [
  {
    name: 'GLITCH_DURATION_MS is 2700ms and ATTACKED glitch text preserves damage value',
    run: () => {
      assertEqual(GLITCH_DURATION_MS, 2700, 'GLITCH_DURATION_MS must be 2700ms');

      const [entry] = ps.translateEvents(
        [
          {
            type: 'ATTACKED',
            attackerId: 'player',
            targetId: 'patrol_01',
            damage: 15,
            targetRemainingHp: 35,
          },
        ],
        45,
        'UNDECIDED',
      );
      assert(entry !== undefined, 'ATTACKED must translate to a log entry');
      assertEqual(entry.isGlitch, true, 'entry must be marked isGlitch at lucidity 45');
      assertEqual(entry.trueText, '[Gây 15 sát thương lên Tuần Vệ Ngoại Vi]', 'trueText check');
      assertEqual(
        entry.fakeText,
        '[KHÔI PHỤC MÀN CHE: Gây 15 sát thương lên Chiến Binh Vong Cốt]',
        'glitch fakeText must preserve damage number',
      );
    },
  },
  {
    name: 'Natural glitch warning fires when lucidity crosses >= 30 in gameplay and does not duplicate',
    run: () => {
      const engine = new GameEngine();
      const state = engine.getState();

      // Kill patrol_01 (+15 -> 15/100)
      const patrol1 = state.entities.find((e) => e.id === 'patrol_01')!;
      patrol1.hp = 15;
      patrol1.position = { x: 4, y: 3 };
      state.player.position = { x: 3, y: 3 };
      const killEvents = engine.handleAction({ type: 'MOVE', direction: 'right' });
      const killPacket = ps.buildDisplayPacket(state, killEvents);
      assertEqual(killPacket.mode, 'illusion', 'still illusion at 15');
      assert(
        !killPacket.logs.some((log) => log.isWarning),
        'no glitch warning at 15',
      );

      // Walk into room_depot (+15 -> 30/100) => natural glitch warning must emit automatically
      state.player.position = { x: 6, y: 3 };
      const depotEvents = engine.handleAction({ type: 'MOVE', direction: 'right' });
      const depotPacket = ps.buildDisplayPacket(state, depotEvents);
      assertEqual(depotPacket.mode, 'glitch', 'should enter glitch at 30');
      const warningLog = depotPacket.logs.find((log) => log.isWarning);
      assert(warningLog !== undefined, 'natural glitch warning must appear when crossing 30');
      assertEqual(
        warningLog?.text,
        '[CẢNH BÁO]: Phát hiện nhiễu Màn Che Nhận Thức... Đang hiệu chỉnh lại.',
        'natural glitch warning verbatim check',
      );

      // Further lucidity gain inside glitch (30 -> 45) must NOT re-emit warning
      const extraEvents = engine.debugAddLucidity(15);
      const extraPacket = ps.buildDisplayPacket(state, extraEvents);
      assert(
        !extraPacket.logs.some((log) => log.isWarning),
        'must not re-emit glitch warning once already >= 30',
      );
    },
  },
  {
    name: 'patrol_01 and captain_01 NPC_TALKED texts match STYLE_GLOSSARY without double quotes',
    run: () => {
      const [patrolTalk] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'patrol_01', hasBadge: false }],
        75,
        'BREAK',
      );
      assertEqual(
        patrolTalk.text,
        'Tuần Vệ Ngoại Vi: "Đứng yên tại chỗ. Màn sương trong mắt ngươi đã tan — hãy tiến về Trạm Kiểm Soát Nội Thành để chịu thẩm vấn theo Đế luật."',
        'patrol_01 talkDialogue verbatim',
      );

      const [captainNoBadge] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'captain_01', hasBadge: false }],
        75,
        'BREAK',
      );
      assert(!captainNoBadge.text.includes('""'), 'captain no badge must not have ""');

      const [captainWithBadge] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'captain_01', hasBadge: true }],
        75,
        'BREAK',
      );
      assert(!captainWithBadge.text.includes('""'), 'captain with badge must not have ""');
      assert(
        captainWithBadge.text.includes('Phù hiệu Trị an của đội giữ kho'),
        'captain with badge must use talkDialogueWithBadge',
      );
    },
  },
  {
    name: 'roomVisualSummary reflects only alive entities in the current room (Talkable & Boss legend)',
    run: () => {
      const engine = new GameEngine();
      let state = engine.getState();

      // Room 1 UNDECIDED: patrol_01 is regular entity
      let packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.roomVisualSummary.hasRegularEntity, true, 'Room 1 UNDECIDED has regular entity');
      assertEqual(packet.roomVisualSummary.hasPeacefulTalkable, false, 'Room 1 UNDECIDED has no talkable');
      assertEqual(packet.roomVisualSummary.hasHostileBoss, false, 'Room 1 UNDECIDED has no boss');

      // Room 1 BREAK with patrol_01 alive & unprovoked: talkable appears
      engine.debugAddLucidity(75);
      engine.handleAction({ type: 'CHOOSE_FILTER', choice: 'BREAK' });
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.roomVisualSummary.hasRegularEntity, false, 'Room 1 BREAK unprovoked has no red entity');
      assertEqual(packet.roomVisualSummary.hasPeacefulTalkable, true, 'Room 1 BREAK has talkable patrol_01');
      assertEqual(packet.roomVisualSummary.hasHostileBoss, false, 'Room 1 BREAK has no boss');

      // If patrol_01 is dead in Room 1, Room 1 legend must NOT show Giao tiếp (even though Room 2/3 have talkable NPCs)
      state.entities = state.entities.filter((e) => e.id !== 'patrol_01');
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(
        packet.roomVisualSummary.hasPeacefulTalkable,
        false,
        'empty Room 1 must not show talkable legend from other rooms',
      );

      // Room 3 KEEP: merchant_01 is regular entity, captain_01 is hostile Boss
      engine.reset();
      state = engine.getState();
      engine.debugAddLucidity(75);
      engine.handleAction({ type: 'CHOOSE_FILTER', choice: 'KEEP' });
      state.currentRoomId = 'room_checkpoint';
      state.player.roomId = 'room_checkpoint';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.roomVisualSummary.hasRegularEntity, true, 'Room 3 KEEP has regular entity merchant_01');
      assertEqual(packet.roomVisualSummary.hasHostileBoss, true, 'Room 3 KEEP has hostile boss captain_01');
      assertEqual(packet.roomVisualSummary.hasPeacefulTalkable, false, 'Room 3 KEEP has no talkable');
    },
  },
  {
    name: 'Modes, Veil HUD labels, and all 4 v0.5.0 Ending variants (+ AWAKENED Chuộc Tội) match STYLE_GLOSSARY 8.5 verbatim',
    run: () => {
      assertEqual(getPerceptionMode(100, 'KEEP'), 'illusion', 'KEEP forces illusion');
      assertEqual(getPerceptionMode(0, 'BREAK'), 'truth', 'BREAK forces truth');
      assertEqual(getVeilStatusLabel(15, 'UNDECIDED'), 'Ổn định', '0-29 label');
      assertEqual(getVeilStatusLabel(30, 'UNDECIDED'), 'Nhiễu', '30-69 label');
      assertEqual(getVeilStatusLabel(70, 'UNDECIDED'), 'Rạn vỡ', '70+ UNDECIDED label');
      assertEqual(getVeilStatusLabel(70, 'KEEP'), 'Đã khóa', 'KEEP label');
      assertEqual(getVeilStatusLabel(70, 'BREAK'), 'Đã xé', 'BREAK label');

      const keepEnding = ps.getEndingDisplay(
        'SUMMONER_BLADE',
        'KEEP',
        { guardsKilled: 2, civiliansKilled: 0 },
        'OUTLAW',
      );
      assertEqual(
        keepEnding?.title,
        'Kết cục 1: Lưỡi Gươm Của Kẻ Triệu Hồi',
        'Ending 1 KEEP title',
      );
      assertEqual(
        keepEnding?.body,
        'Phong thư ẩm mốc từ Tàn Lũy Ngoại Giới đã về tay Liên Lạc Viên Kháng Chiến dưới lòng đất. Hệ thống lập tức ghi nhận chiến công — nhưng dải sương xám che mờ nửa dưới trang giấy vẫn để lại một vết gợn khó yên, ngay khi đội kháng chiến bắt đầu dồn lực về vùng rừng đầm ngoài biên ải.',
        'Ending 1 KEEP Act 2 body verbatim per STYLE_GLOSSARY 9.5',
      );
      assertEqual(keepEnding?.isTruthEnding, false, 'Ending 1 isTruthEnding = false');

      const ruleBreakerEnding = ps.getEndingDisplay(
        'SUMMONER_BLADE',
        'BREAK',
        { guardsKilled: 1, civiliansKilled: 0 },
        'OUTLAW',
      );
      assertEqual(
        ruleBreakerEnding?.title,
        'Kết cục 2: Kẻ Phá Luật',
        'Ending 2 RULE_BREAKER title',
      );
      assertEqual(
        ruleBreakerEnding?.body,
        'Bức mật thư mang dấu gia huy quý tộc cũ đổi thành bạc tươi giữa bóng tối Hầm Cống Ngoại Vi. Đã nhìn thấu cả vết tích tự hủy bốn trăm năm trước lẫn cuộc mặc cả ngầm sau lưng Thánh Viện, ngươi vẫn không đứng về phía nào — giữ lấy phần lợi của riêng mình khi cả hai thế lực chuẩn bị đụng độ ngoài vùng rừng đầm.',
        'Ending 2 RULE_BREAKER Act 2 body verbatim per STYLE_GLOSSARY 9.5',
      );
      assertEqual(ruleBreakerEnding?.isTruthEnding, true, 'Ending 2 isTruthEnding = true');

      const awakenedClean = ps.getEndingDisplay(
        'AWAKENED',
        'BREAK',
        { guardsKilled: 2, civiliansKilled: 0 },
        'CITIZEN',
        false,
      );
      assertEqual(
        awakenedClean?.title,
        'Kết cục 3: Người Xé Màn Sương',
        'Ending 3 AWAKENED title',
      );
      assertEqual(
        awakenedClean?.body,
        'Bức mật thư mang dấu gia huy quý tộc cũ được niêm phong và chuyển thẳng vào hồ sơ của Sảnh Pháp Chế. Giữa hai mặt tối đều đã phơi bày — một Đế Quốc vận hành bằng luật sắt vô cảm và một Thánh Viện sẵn sàng bán rẻ các tộc vùng biên để đoạt quyền — ngươi chọn giữ lấy trật tự hiện hữu khi quân tuần tra bắt đầu siết chặt vòng vây hướng về vùng rừng đầm.',
        'Ending 3 AWAKENED Act 2 body verbatim per STYLE_GLOSSARY 9.5',
      );

      const awakenedConvict = ps.getEndingDisplay(
        'AWAKENED',
        'BREAK',
        { guardsKilled: 0, civiliansKilled: 1 },
        'CONVICT',
        true,
      );
      assertEqual(
        awakenedConvict?.body,
        awakenedClean?.body,
        'Ending 3 AWAKENED uses unified Section 9.5 text for CITIZEN & CONVICT',
      );

      const pactEnding = ps.getEndingDisplay(
        'SOVEREIGN_PACT',
        'BREAK',
        { guardsKilled: 0, civiliansKilled: 0 },
        'ENVOY',
      );
      assertEqual(
        pactEnding?.title,
        'Kết cục 4: Khế Ước Ngang Hàng',
        'Ending 4 SOVEREIGN_PACT title',
      );
      assertEqual(
        pactEnding?.body,
        'Dấu gia huy quý tộc cũ nằm cạnh dấu triện Hội Đồng Giám Viện được Ban Chấp Pháp niêm phong chuyển thẳng lên Thượng đỉnh. Với Lăng Kính Thực Tại còn nguyên vẹn cùng chứng cứ vạch trần kẻ đứng sau Thánh Viện trong tay, ngươi đã nắm thế chủ động trên bàn đàm phán — và điểm đến kế tiếp chính là vùng rừng đầm ngoài sổ bộ nơi đầu não Thánh Viện đang ẩn mình.',
        'Ending 4 SOVEREIGN_PACT Act 2 body verbatim per STYLE_GLOSSARY 9.5',
      );
    },
  },
  {
    name: 'Phase 4 Step 4A: getBuildOptions() exposes [HỆ THỐNG] labels/systemNote without leaking undead truth, and getBuildDisplayLabel() switches only on BREAK',
    run: () => {
      const options = ps.getBuildOptions();
      assertEqual(
        options.title,
        '[HỆ THỐNG] KHỞI TẠO HỒ SƠ TRIỆU HỒI',
        'build screen title verbatim',
      );
      assertEqual(options.raceGroupLabel, 'CHỦNG TỘC', 'race group label');
      assertEqual(options.classGroupLabel, 'LỚP NGHỀ', 'class group label');
      assertEqual(options.startButtonLabel, 'Khởi hành', 'start button label');
      assertEqual(options.baseMaxHp, 100, 'baseMaxHp from entities.json');
      assertEqual(options.baseAttack, 15, 'baseAttack from entities.json');
      assertEqual(options.races.length, 4, '4 race options');
      assertEqual(options.classes.length, 4, '4 class options');

      const undeadOpt = options.races.find((r) => r.id === 'undead_outsider')!;
      assertEqual(undeadOpt.displayName, 'Khung Thể Dị Hình', 'undead masked label');
      assertEqual(
        undeadOpt.systemHeader,
        '[HỆ THỐNG]: Khung Thể Dị Hình',
        'undead systemHeader',
      );
      assertEqual(
        undeadOpt.systemNote,
        '[CẢNH BÁO ĐỒNG BỘ]: Tín hiệu thể chất bất thường — kháng sát thương vật lý cao.',
        'undead systemNote verbatim',
      );
      assert(
        !JSON.stringify(undeadOpt).includes('Bất Tử Dị Giới'),
        'build options must never leak Bất Tử Dị Giới before BREAK',
      );

      // HUD build label across states
      const engine = new GameEngine('undead_outsider', 'iron_vanguard');
      const state = engine.getState();
      assertEqual(
        ps.getBuildDisplayLabel(state),
        'Khung Thể Dị Hình · Thiết Vệ',
        '0 lucidity UNDECIDED uses systemLabel',
      );
      state.lucidity = 45;
      assertEqual(
        ps.getBuildDisplayLabel(state),
        'Khung Thể Dị Hình · Thiết Vệ',
        'glitch UNDECIDED still uses systemLabel',
      );
      state.lucidity = 70;
      assertEqual(
        ps.getBuildDisplayLabel(state),
        'Khung Thể Dị Hình · Thiết Vệ',
        '70 lucidity UNDECIDED before BREAK still uses systemLabel',
      );
      state.filterChoice = 'KEEP';
      assertEqual(
        ps.getBuildDisplayLabel(state),
        'Khung Thể Dị Hình · Thiết Vệ',
        'KEEP keeps masked systemLabel',
      );
      state.filterChoice = 'BREAK';
      assertEqual(
        ps.getBuildDisplayLabel(state),
        'Bất Tử Dị Giới · Thiết Vệ',
        'BREAK reveals true race name Bất Tử Dị Giới',
      );
    },
  },
  {
    name: 'Phase 5 v0.3: Inventory effectiveHealAmount & (+10 Thích Nghi) description note for human vs non-human and non-healing items',
    run: () => {
      const itemIds = ['healing_tonic', 'warm_bread', 'patrol_badge'];

      const humanItems = ps.getDisplayInventory(itemIds, 10, 'UNDECIDED', 'human');
      assertEqual(humanItems[0].healAmount, 35, 'tonic base heal 35');
      assertEqual(humanItems[0].effectiveHealAmount, 45, 'human tonic effective heal 45');
      assert(
        humanItems[0].description.endsWith(' (+10 Thích Nghi)'),
        'human healing_tonic illusion description appends (+10 Thích Nghi)',
      );
      assert(
        humanItems[0].trueDescription.endsWith(' (+10 Thích Nghi)'),
        'human healing_tonic trueDescription appends (+10 Thích Nghi) for glitch flash',
      );
      assertEqual(humanItems[1].effectiveHealAmount, 35, 'human bread effective heal 35');
      assert(
        humanItems[1].description.endsWith(' (+10 Thích Nghi)'),
        'human warm_bread description appends (+10 Thích Nghi)',
      );
      assertEqual(humanItems[2].effectiveHealAmount, undefined, 'badge has no heal');
      assert(
        !humanItems[2].description.includes('Thích Nghi'),
        'non-healing patrol_badge must NOT append (+10 Thích Nghi)',
      );

      // Truth mode check for human
      const humanTruthItems = ps.getDisplayInventory(['healing_tonic'], 75, 'BREAK', 'human');
      assertEqual(
        humanTruthItems[0].description,
        'Bình dược tề tiêu chuẩn cấp phát cho Tuần vệ biên trấn. Hồi 35 HP. (+10 Thích Nghi)',
        'human truth description verbatim with (+10 Thích Nghi)',
      );

      // Non-human check
      const elfItems = ps.getDisplayInventory(itemIds, 10, 'UNDECIDED', 'dark_elf');
      assertEqual(elfItems[0].effectiveHealAmount, 35, 'dark_elf tonic effective heal 35');
      assert(
        !elfItems[0].description.includes('Thích Nghi'),
        'dark_elf must not append (+10 Thích Nghi)',
      );
      assertEqual(elfItems[1].effectiveHealAmount, 25, 'dark_elf bread effective heal 25');
      assertEqual(elfItems[2].effectiveHealAmount, undefined, 'badge has no heal');

      // Also verify buildDisplayPacket wires state.selectedRaceId automatically
      const engine = new GameEngine('human', 'brawler');
      engine.getState().inventory.push('warm_bread');
      const packet = ps.buildDisplayPacket(engine.getState(), []);
      const breadItem = packet.inventory.find((i) => i.id === 'warm_bread')!;
      assertEqual(
        breadItem.effectiveHealAmount,
        35,
        'buildDisplayPacket passes selectedRaceId to inventory',
      );
      assert(
        breadItem.description.endsWith(' (+10 Thích Nghi)'),
        'buildDisplayPacket inventory includes (+10 Thích Nghi) for human',
      );
    },
  },
  {
    name: 'Phase 4 Step 4A: captain_01 NPC_TALKED translates all 3 raceTalkDialogue variants and appends talkDialogueWithBadge cleanly without double quotes',
    run: () => {
      const expectations: Array<{
        raceId: 'human' | 'dark_elf' | 'undead_outsider';
        snippet: string;
      }> = [
        { raceId: 'human', snippet: 'Nhân loại dị giới, ánh mắt vừa mới tỉnh lại sao?' },
        { raceId: 'dark_elf', snippet: 'Hắc Tinh Linh... huyết mạch nhạy bén hiếm thấy' },
        {
          raceId: 'undead_outsider',
          snippet: 'hơi thở của một Bất Tử Giả không thuộc biên chế Đế Quốc',
        },
      ];

      for (const { raceId, snippet } of expectations) {
        const [noBadge] = ps.translateEvents(
          [{ type: 'NPC_TALKED', entityId: 'captain_01', hasBadge: false, raceId }],
          75,
          'BREAK',
        );
        assert(noBadge.text.includes(snippet), `${raceId} without badge includes race dialogue`);
        assert(
          !noBadge.text.includes('Phù hiệu Trị an của đội giữ kho'),
          `${raceId} without badge omits badge line`,
        );
        assert(!noBadge.text.includes('""'), `${raceId} without badge has no ""`);

        const [withBadge] = ps.translateEvents(
          [{ type: 'NPC_TALKED', entityId: 'captain_01', hasBadge: true, raceId }],
          75,
          'BREAK',
        );
        assert(withBadge.text.includes(snippet), `${raceId} with badge keeps race dialogue`);
        assert(
          withBadge.text.includes(
            'Phù hiệu Trị an của đội giữ kho... Sống hay chết, để thượng cấp định đoạt.',
          ),
          `${raceId} with badge appends standalone badge follow-up`,
        );
        assert(!withBadge.text.includes('""'), `${raceId} with badge has no ""`);
      }
    },
  },
  {
    name: 'Phase 5 v0.3: BOSS_CHOICE_REACHED & Trait logs (combo_strike, first_strike +10, riposte_strike +10, iron_stance riposteArmed, and undying_frame + iron_stance)',
    run: () => {
      // 1. BOSS_CHOICE_REACHED log & bossPrompt in DisplayPacket
      const [bossChoiceLog] = ps.translateEvents(
        [{ type: 'BOSS_CHOICE_REACHED', entityId: 'captain_01' }],
        75,
        'BREAK',
      );
      assertEqual(
        bossChoiceLog.text,
        'Đội Trưởng Kiểm Soát đang chờ ngươi hạ tay. Ngươi sẽ làm gì?',
        'BOSS_CHOICE_REACHED prompt verbatim',
      );

      const engine = new GameEngine();
      engine.getState().pendingBossChoice = true;
      const packet = ps.buildDisplayPacket(engine.getState(), []);
      assertEqual(packet.bossPrompt?.surrenderLabel, 'Hạ tay chịu áp giải', 'surrender button label');
      assertEqual(
        packet.bossPrompt?.surrenderNote,
        'Chấp nhận đình chiến · Tiến vào Nội Thành',
        'surrender button note omits spoiler (Kết cục 2)',
      );
      assertEqual(packet.bossPrompt?.fightLabel, 'Ra đòn mở đường', 'fight button label');

      // 2. combo_strike, first_strike (+10), and riposte_strike (+10) logs
      const comboLogs = ps.translateEvents(
        [
          {
            type: 'ATTACKED',
            attackerId: 'player',
            targetId: 'patrol_01',
            damage: 22,
            targetRemainingHp: 28,
            triggeredTraitId: 'combo_strike',
            bonusDamage: 6,
          },
        ],
        10,
        'UNDECIDED',
      );
      assertEqual(comboLogs.length, 2, 'combo_strike emits attack + trait log');
      assertEqual(comboLogs[1].text, '[Liên Hoàn Quyền: +6 sát thương!]', 'combo_strike verbatim');

      const firstStrikeLogs = ps.translateEvents(
        [
          {
            type: 'ATTACKED',
            attackerId: 'player',
            targetId: 'captain_01',
            damage: 30,
            targetRemainingHp: 80,
            triggeredTraitId: 'first_strike',
            bonusDamage: 10,
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(firstStrikeLogs.length, 2, 'first_strike emits attack + trait log');
      assertEqual(
        firstStrikeLogs[1].text,
        '[Nhát Chém Tiên Phong: +10 sát thương!]',
        'first_strike +10 verbatim',
      );

      const riposteLogs = ps.translateEvents(
        [
          {
            type: 'ATTACKED',
            attackerId: 'player',
            targetId: 'patrol_01',
            damage: 24,
            targetRemainingHp: 26,
            triggeredTraitId: 'riposte_strike',
            bonusDamage: 10,
          },
        ],
        40,
        'UNDECIDED',
      );
      assertEqual(riposteLogs.length, 2, 'riposte_strike emits attack + trait log');
      assertEqual(riposteLogs[0].isGlitch, true, 'attack entry glitches at lucidity 40');
      assertEqual(
        riposteLogs[1].text,
        '[Thế Phản Công: +10 sát thương!]',
        'riposte_strike verbatim per STYLE_GLOSSARY 5.3',
      );

      // 3. Combined undying_frame + iron_stance (riposteArmed === true & flatDamageReduced === 2)
      const combinedGuardLogs = ps.translateEvents(
        [
          {
            type: 'ENEMY_ATTACKED',
            attackerId: 'patrol_02',
            damage: 5,
            playerRemainingHp: 130,
            damageReduced: 9,
            flatDamageReduced: 2,
            riposteArmed: true,
            triggeredTraitId: 'iron_stance',
          },
        ],
        40,
        'UNDECIDED',
      );
      assertEqual(combinedGuardLogs.length, 2, 'guarded hit emits hit + iron_stance arming log');
      assertEqual(combinedGuardLogs[0].isGlitch, true, 'hit entry glitches at lucidity 40');
      assertEqual(
        combinedGuardLogs[0].trueText,
        '[Tuần Vệ Bảo Hộ tấn công, gây 5 sát thương! (-2 sát thương)]',
        'hit trueText preserves (-2 sát thương) even when paired with iron_stance',
      );
      assertEqual(
        combinedGuardLogs[0].fakeText,
        '[KHÔI PHỤC MÀN CHE: Đao Phủ Vong Cốt gây 5 sát thương! (-2 sát thương)]',
        'hit resolved glitch text preserves (-2 sát thương) without leaking truth name',
      );
      assertEqual(
        combinedGuardLogs[1].text,
        '[Thế Thủ Thép: Giảm nửa sát thương, nạp Thế Phản Công (+10 sát thương cho đòn đánh tới)!]',
        'iron_stance arming log verbatim per STYLE_GLOSSARY 5.3',
      );
    },
  },
  {
    name: 'Phase 4 Step 4A: inspectEntity() across Ổn định, Nhiễu (glitch), KEEP, and BREAK (!provoked vs provoked)',
    run: () => {
      const engine = new GameEngine();
      const state = engine.getState();

      // 1. Ổn định (0-29, UNDECIDED): courier_01 must still show Thù địch (no civilian leak!)
      state.lucidity = 10;
      state.filterChoice = 'UNDECIDED';
      const stableInspect = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(stableInspect.displayName, 'Thây Ma Tải Xác', 'illusion name at 10');
      assertEqual(stableInspect.hp, 45, 'courier hp 45');
      assertEqual(stableInspect.maxHp, 45, 'courier maxHp 45');
      assertEqual(stableInspect.attack, 0, 'courier attack 0');
      assertEqual(stableInspect.statusLabel, 'Thù địch', 'must not leak peaceful label before BREAK');
      assertEqual(stableInspect.isPeacefulTalkable, false, 'not talkable before BREAK');
      assertEqual(stableInspect.isGlitching, false, 'not glitching at 10');
      assertEqual(stableInspect.glitchTruthName, undefined, 'no glitchTruthName at 10');

      // 2. Nhiễu (30-69, UNDECIDED): isGlitching === true with glitchTruthName
      state.lucidity = 45;
      const glitchInspect = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(glitchInspect.displayName, 'Thây Ma Tải Xác', 'resolved displayName is illusion');
      assertEqual(glitchInspect.isGlitching, true, 'isGlitching true at 45 UNDECIDED');
      assertEqual(glitchInspect.glitchTruthName, 'Phu Chở Lương', 'glitchTruthName exposed for 2700ms flash');
      assertEqual(glitchInspect.statusLabel, 'Thù địch', 'still Thù địch during glitch');
      assertEqual(glitchInspect.isPeacefulTalkable, false, 'still not talkable during glitch');

      // 3. KEEP: locked illusion, no glitch
      state.lucidity = 70;
      state.filterChoice = 'KEEP';
      const keepInspect = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(keepInspect.displayName, 'Thây Ma Tải Xác', 'KEEP locks illusion name');
      assertEqual(keepInspect.isGlitching, false, 'no glitch in KEEP');
      assertEqual(keepInspect.statusLabel, 'Thù địch', 'Thù địch in KEEP');

      // 4. BREAK unprovoked vs provoked
      state.filterChoice = 'BREAK';
      const breakPeaceful = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(breakPeaceful.displayName, 'Phu Chở Lương', 'BREAK shows truth name');
      assertEqual(
        breakPeaceful.statusLabel,
        'Hòa bình — Tiếp cận để giao tiếp',
        'unprovoked BREAK shows peaceful talk label',
      );
      assertEqual(breakPeaceful.isPeacefulTalkable, true, 'isPeacefulTalkable true');
      assertEqual(breakPeaceful.isGlitching, false, 'no glitch in BREAK');

      const courier = state.entities.find((e) => e.id === 'courier_01')!;
      courier.provoked = true;
      const breakProvoked = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(breakProvoked.displayName, 'Phu Chở Lương', 'still truth name when provoked');
      assertEqual(breakProvoked.statusLabel, 'Thù địch', 'provoked BREAK switches to Thù địch');
      assertEqual(breakProvoked.isPeacefulTalkable, false, 'not talkable when provoked');

      // 5. Dead or unknown entity returns null
      courier.hp = 0;
      assertEqual(ps.inspectEntity(state, 'courier_01'), null, 'dead entity returns null');
      assertEqual(ps.inspectEntity(state, 'non_existent'), null, 'unknown entity returns null');
    },
  },
  {
    name: 'Phase 5 v0.3: ROOM_AMBIENT_OBSERVED translates across illusion, glitch (2700ms), and truth verbatim per STYLE_GLOSSARY 6.1',
    run: () => {
      const ambientEvent = {
        type: 'ROOM_AMBIENT_OBSERVED' as const,
        roomId: 'room_depot',
        position: { x: 1, y: 3 },
      };

      const expectedTruth =
        'Phía trước kho quân nhu, Phu Chở Lương run rẩy lùi lại trong lúc Tuần Vệ Bảo Hộ bước lên chắn trước mặt công dân.';
      const expectedIllusion =
        'Phía trước kho lương, Thây Ma Tải Xác rít lên giữa đống hàng trong lúc Đao Phủ Vong Cốt giơ cao lưỡi rìu.';
      const expectedGlitchSync =
        '[KHÔI PHỤC MÀN CHE: Phía trước kho lương, Thây Ma Tải Xác rít lên giữa đống hàng trong lúc Đao Phủ Vong Cốt giơ cao lưỡi rìu.]';

      const [illusionLog] = ps.translateEvents([ambientEvent], 15, 'UNDECIDED');
      assertEqual(illusionLog.isGlitch, false, 'illusion ambient is not glitch');
      assertEqual(illusionLog.isTruth, false, 'illusion ambient is not truth');
      assertEqual(illusionLog.text, expectedIllusion, 'illusion ambient verbatim');

      const [glitchLog] = ps.translateEvents([ambientEvent], 36, 'UNDECIDED');
      assertEqual(glitchLog.isGlitch, true, 'glitch ambient has isGlitch true');
      assertEqual(glitchLog.trueText, expectedTruth, 'glitch ambient flashes truth for 2700ms');
      assertEqual(glitchLog.fakeText, expectedGlitchSync, 'glitch ambient resolves to KHÔI PHỤC MÀN CHE');

      const [truthLog] = ps.translateEvents([ambientEvent], 75, 'BREAK');
      assertEqual(truthLog.isGlitch, false, 'truth ambient is not glitch');
      assertEqual(truthLog.isTruth, true, 'truth ambient isTruth true');
      assertEqual(truthLog.text, expectedTruth, 'truth ambient verbatim');
    },
  },
  {
    name: 'Phase 5 v0.3: undead_outsider BREAK unmasking log (STYLE_GLOSSARY 6.2), DisplayPacket.isRiposteReady & codexEndingKey, and getCodexDefinitions()',
    run: () => {
      // 1. undead_outsider BREAK emits 2 log lines in exact order; human/dark_elf emit 1; KEEP never leaks
      const undeadEngine = new GameEngine('undead_outsider', 'iron_vanguard');
      undeadEngine.debugAddLucidity(75);
      const breakEvents = undeadEngine.handleAction({ type: 'CHOOSE_FILTER', choice: 'BREAK' });
      const undeadPacket = ps.buildDisplayPacket(undeadEngine.getState(), breakEvents);
      assertEqual(undeadPacket.logs.length, 2, 'undead_outsider BREAK emits 2 log lines');
      assertEqual(
        undeadPacket.logs[0].text,
        'Ngươi xé toạc Màn Che. Mọi tiếng gầm khát máu tắt lịm — chỉ còn lại thế giới thật lạnh lẽo và trần trụi.',
        'first BREAK log line verbatim',
      );
      assertEqual(
        undeadPacket.logs[1].text,
        "Màn sương tan biến — thứ ẩn dưới lớp vỏ 'Khung Thể Dị Hình' không phải sinh vật sống, mà là thân xác lạnh ngắt của một Bất Tử Dị Giới.",
        'second undead_outsider unmasking log line verbatim per STYLE_GLOSSARY 6.2',
      );

      const humanBreakLogs = ps.translateEvents(
        [{ type: 'FILTER_CHOICE_MADE', choice: 'BREAK' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(humanBreakLogs.length, 1, 'human BREAK emits only 1 log line');

      const undeadKeepLogs = ps.translateEvents(
        [{ type: 'FILTER_CHOICE_MADE', choice: 'KEEP', appliedModifierId: 'summoner_blessing' }],
        75,
        'KEEP',
        'undead_outsider',
      );
      assertEqual(undeadKeepLogs.length, 1, 'undead_outsider KEEP emits 1 log line');
      assert(
        !JSON.stringify(undeadKeepLogs).includes('Bất Tử Dị Giới'),
        'KEEP must never leak Bất Tử Dị Giới',
      );

      // 2. DisplayPacket.isRiposteReady & codexEndingKey across all 3 endings
      const state = undeadEngine.getState();
      assertEqual(undeadPacket.isRiposteReady, false, 'isRiposteReady starts false');
      assertEqual(undeadPacket.codexEndingKey, undefined, 'codexEndingKey undefined before ending');

      state.isRiposteReady = true;
      assertEqual(ps.buildDisplayPacket(state, []).isRiposteReady, true, 'isRiposteReady reflects state');

      state.filterChoice = 'KEEP';
      state.endingId = 'SUMMONER_BLADE';
      assertEqual(
        ps.buildDisplayPacket(state, []).codexEndingKey,
        'SUMMONER_BLADE',
        'SUMMONER_BLADE + KEEP maps to SUMMONER_BLADE',
      );

      state.filterChoice = 'BREAK';
      state.endingId = 'SUMMONER_BLADE';
      assertEqual(
        ps.buildDisplayPacket(state, []).codexEndingKey,
        'RULE_BREAKER',
        'SUMMONER_BLADE + BREAK maps to RULE_BREAKER (Kẻ Phá Luật)',
      );

      state.filterChoice = 'BREAK';
      state.endingId = 'AWAKENED';
      assertEqual(
        ps.buildDisplayPacket(state, []).codexEndingKey,
        'AWAKENED',
        'AWAKENED maps to AWAKENED',
      );

      state.filterChoice = 'BREAK';
      state.endingId = 'SOVEREIGN_PACT';
      assertEqual(
        ps.buildDisplayPacket(state, []).codexEndingKey,
        'SOVEREIGN_PACT',
        'SOVEREIGN_PACT maps to SOVEREIGN_PACT',
      );

      // 3. getCodexDefinitions() returns canonical 4 entries without spoiling locked label
      const defs = ps.getCodexDefinitions();
      assertEqual(defs.length, 4, '4 codex definitions');
      assertEqual(defs[0].key, 'SUMMONER_BLADE', 'codex 0 key');
      assertEqual(defs[0].title, 'Lưỡi Gươm Của Kẻ Triệu Hồi', 'codex 0 title');
      assertEqual(defs[1].key, 'RULE_BREAKER', 'codex 1 key');
      assertEqual(defs[1].title, 'Kẻ Phá Luật', 'codex 1 title');
      assertEqual(defs[2].key, 'AWAKENED', 'codex 2 key');
      assertEqual(defs[2].title, 'Người Xé Màn Sương', 'codex 2 title');
      assertEqual(defs[3].key, 'SOVEREIGN_PACT', 'codex 3 key');
      assertEqual(defs[3].title, 'Khế Ước Ngang Hàng', 'codex 3 title');
      for (const def of defs) {
        assertEqual(def.lockedLabel, '??? — Chưa mở khóa', `${def.key} lockedLabel never spoils`);
      }
    },
  },
  {
    name: 'Phase 6 v0.4: world_relic 3-state DisplayItem (UNDECIDED dormant + 2700ms glitch + 70-UNDECIDED truth guard, KEEP, BREAK, no Thích Nghi) & imperial_salve',
    run: () => {
      // 1. UNDECIDED at 0-29: dormant illusion, canUse false, actionLabel 'Chưa thức tỉnh', NO (+10 Thích Nghi)
      const [dormantStable] = ps.getDisplayInventory(['world_relic'], 10, 'UNDECIDED', 'human');
      assertEqual(dormantStable.name, 'Lõi Thánh Vật Ngủ Yên', 'dormant illusion name');
      assertEqual(
        dormantStable.description,
        'Báu Vật Thế Giới đi cùng ngươi qua khe nứt triệu hồi. Đang ngủ yên — chỉ thức tỉnh khi Màn Che định hình.',
        'dormant illusion description verbatim',
      );
      assertEqual(dormantStable.canUse, false, 'dormant relic cannot be used');
      assertEqual(dormantStable.actionLabel, 'Chưa thức tỉnh', 'dormant actionLabel');
      assertEqual(dormantStable.isGlitch, false, 'not glitching at lucidity 10');
      assertEqual(dormantStable.isTruth, false, 'not truth when UNDECIDED');
      assert(!dormantStable.description.includes('Thích Nghi'), 'no Thích Nghi on world_relic');

      // 2. UNDECIDED at 30-69 (glitch): flashes Lăng Kính Thực Tại dormant truth for 2700ms, still canUse false
      const [dormantGlitch] = ps.getDisplayInventory(['world_relic'], 45, 'UNDECIDED', 'human');
      assertEqual(dormantGlitch.name, 'Lõi Thánh Vật Ngủ Yên', 'settled glitch name stays dormant');
      assertEqual(dormantGlitch.isGlitch, true, 'isGlitch true at 45 UNDECIDED');
      assertEqual(dormantGlitch.trueName, 'Lăng Kính Thực Tại', 'flashes Lăng Kính Thực Tại');
      assertEqual(
        dormantGlitch.trueDescription,
        'Báu Vật Thế Giới bị Thánh Viện gắn khóa bóp méo nhận thức người mang...',
        'flashes dormant truth description verbatim',
      );
      assertEqual(dormantGlitch.canUse, false, 'glitch dormant still cannot be used');
      assertEqual(dormantGlitch.actionLabel, 'Chưa thức tỉnh', 'glitch dormant actionLabel');

      // 3. UNDECIDED at 70 (before choosing KEEP/BREAK): must NOT leak awakened truth!
      const [dormantAtThreshold] = ps.getDisplayInventory(['world_relic'], 70, 'UNDECIDED', 'human');
      assertEqual(
        dormantAtThreshold.name,
        'Lõi Thánh Vật Ngủ Yên',
        'at 70 UNDECIDED before BREAK, world_relic stays dormant',
      );
      assertEqual(dormantAtThreshold.isTruth, false, 'never leaks isTruth before BREAK');
      assertEqual(dormantAtThreshold.canUse, false, 'cannot use before choosing KEEP/BREAK');

      // 4. KEEP: Trái Tim Chinh Phạt, canUse true, exact actionLabel, no Thích Nghi
      const [keepRelic] = ps.getDisplayInventory(['world_relic'], 70, 'KEEP', 'human');
      assertEqual(keepRelic.name, 'Trái Tim Chinh Phạt', 'KEEP relic name');
      assertEqual(
        keepRelic.description,
        'Báu Vật Thế Giới hòa làm một với Khế Ước Triệu Hồi. Kích hoạt phóng xung kích gây 35 sát thương lên kẻ địch gần nhất trong phòng và hồi 20 HP.',
        'KEEP relic description verbatim',
      );
      assertEqual(keepRelic.canUse, true, 'KEEP relic canUse true');
      assertEqual(
        keepRelic.actionLabel,
        'Kích hoạt (35 sát thương & +20 HP · 1 lượt)',
        'KEEP relic actionLabel verbatim',
      );
      assertEqual(keepRelic.isTruth, false, 'KEEP relic isTruth false');
      assert(!keepRelic.description.includes('Thích Nghi'), 'no Thích Nghi on KEEP relic');

      // 5. BREAK: Lăng Kính Thực Tại, canUse true, exact actionLabel, no Thích Nghi
      const [breakRelic] = ps.getDisplayInventory(['world_relic'], 70, 'BREAK', 'human');
      assertEqual(breakRelic.name, 'Lăng Kính Thực Tại', 'BREAK relic name');
      assertEqual(
        breakRelic.description,
        'Báu Vật Thế Giới đã rũ bỏ khóa nhận thức của Thánh Viện. Dùng để kích hoạt Cộng Hưởng Thực Tại (+5 ATK, +15 Max HP, hồi 30 HP) hoặc giữ nguyên vẹn làm vật chứng trước Pháp Đình.',
        'BREAK relic description verbatim',
      );
      assertEqual(breakRelic.canUse, true, 'BREAK relic canUse true');
      assertEqual(
        breakRelic.actionLabel,
        'Kích hoạt (+5 ATK, +15 Max HP, hồi 30 HP · 1 lượt)',
        'BREAK relic actionLabel verbatim',
      );
      assertEqual(breakRelic.isTruth, true, 'BREAK relic isTruth true');
      assert(!breakRelic.description.includes('Thích Nghi'), 'no Thích Nghi on BREAK relic');

      // 6. imperial_salve gets +10 Thích Nghi for human (55 HP) and 45 HP for non-human
      const [humanSalve] = ps.getDisplayInventory(['imperial_salve'], 75, 'BREAK', 'human');
      assertEqual(humanSalve.name, 'Cao Dưỡng Thương Quân Vụ', 'imperial_salve truth name');
      assertEqual(humanSalve.effectiveHealAmount, 55, 'human imperial_salve effective 55 HP');
      assert(humanSalve.description.endsWith(' (+10 Thích Nghi)'), 'human salve appends Thích Nghi');
      assertEqual(
        humanSalve.actionLabel,
        'Sử dụng (+55 HP · 1 lượt)',
        'human salve actionLabel',
      );
    },
  },
  {
    name: 'Phase 6 v0.4: GATE_LOCKED, CHECKPOINT_BREACHED, CHECKPOINT_ESCORTED, RELIC_ACTIVATED, and Room 4 ROOM_AMBIENT_OBSERVED match STYLE_GLOSSARY 7.2 & 7.3 verbatim',
    run: () => {
      // 1. GATE_LOCKED
      const [sealedIllusion] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_checkpoint', reason: 'CHECKPOINT_SEALED' }],
        70,
        'KEEP',
      );
      assertEqual(
        sealedIllusion.text,
        '[HỆ THỐNG]: Cổng Sào huyệt Nội thành đang bị phong ấn — hãy tiêu diệt Thống Lĩnh Vong Cốt!',
        'GATE_LOCKED CHECKPOINT_SEALED illusion verbatim',
      );

      const [sealedTruth] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_checkpoint', reason: 'CHECKPOINT_SEALED' }],
        75,
        'BREAK',
      );
      assertEqual(
        sealedTruth.text,
        'Cổng sắt Nội Thành đang khóa chốt pháp chế — phải trình diện hoặc vượt qua Đội Trưởng Kiểm Soát.',
        'GATE_LOCKED CHECKPOINT_SEALED truth verbatim',
      );

      const [tribunalGate] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_inner_court', reason: 'TRIBUNAL_IN_SESSION' }],
        75,
        'BREAK',
      );
      assertEqual(
        tribunalGate.text,
        'Cổng sắt phía sau đã đóng chốt trong thời gian mở phiên thẩm vấn Pháp Đình.',
        'GATE_LOCKED TRIBUNAL_IN_SESSION verbatim',
      );

      // 2. CHECKPOINT_BREACHED & CHECKPOINT_ESCORTED
      const [breachIllusion] = ps.translateEvents([{ type: 'CHECKPOINT_BREACHED' }], 70, 'KEEP');
      assertEqual(
        breachIllusion.text,
        '[HỆ THỐNG]: Thống Lĩnh Vong Cốt đã bị thanh tẩy — đường vào Sào huyệt Nội thành đã mở!',
        'CHECKPOINT_BREACHED illusion verbatim',
      );
      const [breachTruth] = ps.translateEvents([{ type: 'CHECKPOINT_BREACHED' }], 75, 'BREAK');
      assertEqual(
        breachTruth.text,
        'Đội Trưởng Kiểm Soát gục ngã — chốt cổng sắt phía Đông bung mở dẫn thẳng vào Tiền Sảnh Nội Thành!',
        'CHECKPOINT_BREACHED truth verbatim',
      );
      const [escortedLog] = ps.translateEvents(
        [{ type: 'CHECKPOINT_ESCORTED', toRoomId: 'room_inner_court', to: { x: 1, y: 3 } }],
        75,
        'BREAK',
      );
      assertEqual(
        escortedLog.text,
        'Hai hàng Tuần vệ mở chốt cổng sắt, áp giải ngươi bước vào Tiền Sảnh Nội Thành để trình diện Phán Quan.',
        'CHECKPOINT_ESCORTED verbatim',
      );

      // 3. RELIC_ACTIVATED (KEEP target, KEEP empty, BREAK)
      const [keepTargetLog] = ps.translateEvents(
        [
          {
            type: 'RELIC_ACTIVATED',
            mode: 'KEEP',
            healAmount: 20,
            targetId: 'magistrate_01',
            damage: 35,
            targetPosition: { x: 6, y: 3 },
          },
        ],
        70,
        'KEEP',
      );
      assertEqual(
        keepTargetLog.text,
        '[Trái Tim Chinh Phạt: Phóng xung kích gây 35 sát thương lên Đại Tư Tế Vong Cốt, hồi 20 HP!]',
        'RELIC_ACTIVATED KEEP with target verbatim',
      );

      const [keepEmptyLog] = ps.translateEvents(
        [{ type: 'RELIC_ACTIVATED', mode: 'KEEP', healAmount: 20 }],
        70,
        'KEEP',
      );
      assertEqual(
        keepEmptyLog.text,
        '[Trái Tim Chinh Phạt: Hấp thụ xung kích, hồi 20 HP!]',
        'RELIC_ACTIVATED KEEP empty room verbatim',
      );

      const [breakRelicLog] = ps.translateEvents(
        [
          {
            type: 'RELIC_ACTIVATED',
            mode: 'BREAK',
            healAmount: 30,
            appliedModifierId: 'relic_clarity',
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        breakRelicLog.text,
        '[Lăng Kính Thực Tại: Kích hoạt Cộng Hưởng Thực Tại (+5 ATK, +15 Max HP, hồi 30 HP)!]',
        'RELIC_ACTIVATED BREAK verbatim',
      );

      // 4. Room 4 ROOM_AMBIENT_OBSERVED (ESCORTED truth vs BREACHED truth vs KEEP illusion vs glitch)
      const [courtEscorted] = ps.translateEvents(
        [
          {
            type: 'ROOM_AMBIENT_OBSERVED',
            roomId: 'room_inner_court',
            position: { x: 1, y: 3 },
            checkpointResolution: 'ESCORTED',
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        courtEscorted.text,
        'Giữa đại sảnh đá trang nghiêm, Thư Lại Pháp Đình bình thản lật sổ biên bản bên cạnh Phán Quan Pháp Chế đang chờ thẩm vấn.',
        'Room 4 ESCORTED ambient verbatim',
      );

      const [courtBreached] = ps.translateEvents(
        [
          {
            type: 'ROOM_AMBIENT_OBSERVED',
            roomId: 'room_inner_court',
            position: { x: 1, y: 3 },
            checkpointResolution: 'BREACHED',
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        courtBreached.text,
        'Còi báo động vang dội khắp đại sảnh — Thư Lại Pháp Đình lùi gấp về sau cột đá khi Phán Quan Pháp Chế bước ra thi hành án.',
        'Room 4 BREACHED truth ambient verbatim',
      );

      const [courtKeep] = ps.translateEvents(
        [
          {
            type: 'ROOM_AMBIENT_OBSERVED',
            roomId: 'room_inner_court',
            position: { x: 1, y: 3 },
            checkpointResolution: 'BREACHED',
          },
        ],
        70,
        'KEEP',
      );
      assertEqual(
        courtKeep.text,
        'Giữa sảnh đá u tối, Tế Phẩm Xiềng Xích co rúm bên bệ máu trong lúc Đại Tư Tế Vong Cốt giương quyền trượng xương.',
        'Room 4 KEEP illusion ambient verbatim',
      );

      const [courtGlitch] = ps.translateEvents(
        [
          {
            type: 'ROOM_AMBIENT_OBSERVED',
            roomId: 'room_inner_court',
            position: { x: 1, y: 3 },
            checkpointResolution: 'ESCORTED',
          },
        ],
        45,
        'UNDECIDED',
      );
      assertEqual(courtGlitch.isGlitch, true, 'Room 4 glitch ambient sets isGlitch');
      assertEqual(
        courtGlitch.fakeText,
        '[KHÔI PHỤC MÀN CHE: Giữa sảnh đá u tối, Tế Phẩm Xiềng Xích co rúm bên bệ máu trong lúc Đại Tư Tế Vong Cốt giương quyền trượng xương.]',
        'Room 4 glitch resolved text verbatim',
      );
    },
  },
  {
    name: 'Phase 6 v0.4: magistrate_01 & scribe_01 dialogues by imperialRecord/raceId/hasBadge, dynamic tribunalPrompt, and Room 4 Boss visuals',
    run: () => {
      // 1. scribe_01 peaceful talk
      const [scribeTalk] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'scribe_01', hasBadge: false }],
        75,
        'BREAK',
      );
      assertEqual(
        scribeTalk.text,
        'Thư Lại Pháp Đình: "Lữ khách đứng nghiêm trước bục xét xử nhé. Ngài Phán Quan trông lạnh lùng vậy thôi, chứ Ngài chỉ chiếu đúng sổ sách Đế luật — tay không vấy máu dân lành thì chẳng ai bị xử oan đâu."',
        'scribe_01 talkDialogue verbatim',
      );

      // 2. magistrate_01 Case 1: civiliansKilled > 0 (even with badge, badge line MUST be omitted!)
      const [magCivilianBlood] = ps.translateEvents(
        [
          {
            type: 'NPC_TALKED',
            entityId: 'magistrate_01',
            hasBadge: true,
            raceId: 'human',
            imperialRecord: { guardsKilled: 1, civiliansKilled: 1 },
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        magCivilianBlood.text,
        'Phán Quan Pháp Chế: "Ta đã đọc biên bản từ trạm ngoài, kẻ dị giới. Dù bị Thánh Viện che mắt, tay ngươi đã vấy máu công dân nộp thuế của Đế Quốc. Đế luật không xóa trắng nợ máu dân thường — hoặc chịu án khổ sai biên trấn để chuộc tội, hoặc nhận án trảm tại đây."',
        'magistrate_01 civiliansKilled > 0 verbatim & omits badge line',
      );

      // 3. magistrate_01 Case 2: spotless 0/0 across all 3 races (+ badge check)
      const raceSnippets: Array<{
        raceId: 'human' | 'dark_elf' | 'undead_outsider';
        expected: string;
      }> = [
        {
          raceId: 'human',
          expected:
            'Phán Quan Pháp Chế: "Ba trạm biên giới không đổ một giọt máu. Một Nhân loại dị giới giữ được lý trí tỉnh táo trước thuật thao túng của Thánh Viện là điều hiếm gặp. Đế luật ghi nhận thiện chí của ngươi."',
        },
        {
          raceId: 'dark_elf',
          expected:
            'Phán Quan Pháp Chế: "Ba trạm biên giới không đổ một giọt máu. Đôi mắt Hắc Tinh Linh đã nhìn thấu màn sương dối trá của Thánh Viện sớm hơn dự liệu của ta. Đế luật ghi nhận sự minh mẫn của ngươi."',
        },
        {
          raceId: 'undead_outsider',
          expected:
            'Phán Quan Pháp Chế: "Ba trạm biên giới không đổ một giọt máu. Một Bất Tử Giả ngoại biên tự bẻ gãy xiềng nhận thức của Thánh Viện mà không làm tổn hại một ai — hồ sơ của ngươi xứng đáng đặt thẳng lên bàn Thượng cấp."',
        },
      ];
      for (const { raceId, expected } of raceSnippets) {
        const [cleanTalk] = ps.translateEvents(
          [
            {
              type: 'NPC_TALKED',
              entityId: 'magistrate_01',
              hasBadge: false,
              raceId,
              imperialRecord: { guardsKilled: 0, civiliansKilled: 0 },
            },
          ],
          75,
          'BREAK',
        );
        assertEqual(cleanTalk.text, expected, `magistrate_01 0/0 ${raceId} verbatim`);
      }

      // 4. magistrate_01 Case 3: civiliansKilled === 0 && guardsKilled > 0 + patrol_badge follow-up
      const [magSelfDefenseWithBadge] = ps.translateEvents(
        [
          {
            type: 'NPC_TALKED',
            entityId: 'magistrate_01',
            hasBadge: true,
            raceId: 'human',
            imperialRecord: { guardsKilled: 2, civiliansKilled: 0 },
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        magSelfDefenseWithBadge.text,
        'Phán Quan Pháp Chế: "Biên bản ghi nhận Tuần vệ biên trấn ngã xuống lúc ngươi còn chìm trong thuật che mắt, nhưng ngươi đã kịp dừng tay trước công dân Đế Quốc. Chiếu theo tiền lệ triệu hồi hai trăm năm, ta miễn án tử cho ngươi."\n"Phù hiệu Trị an ngươi giữ từ kho quân nhu đã được xác nhận — giao lại cho Thư Lại lưu kho Pháp Đình."',
        'magistrate_01 guardsKilled > 0 + badge follow-up verbatim without double quotes',
      );

      // 5. TRIBUNAL_CHOICE_REACHED & dynamic tribunalPrompt + Room 4 Boss visuals
      const [tribunalReachedLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_CHOICE_REACHED', entityId: 'magistrate_01' }],
        75,
        'BREAK',
      );
      assertEqual(
        tribunalReachedLog.text,
        'Phán Quan Pháp Chế đang chờ lời đáp cuối cùng trước Pháp Đình:',
        'TRIBUNAL_CHOICE_REACHED title verbatim',
      );

      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.currentRoomId = 'room_inner_court';
      state.player.roomId = 'room_inner_court';
      state.filterChoice = 'BREAK';
      state.checkpointResolution = 'ESCORTED';
      state.pendingTribunalChoice = true;

      // Clean record + intact world_relic -> 3 options (Residency, Present Relic, Defy)
      let packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.tribunalPrompt?.options.length, 3, '3 tribunal options when clean + relic');
      assertEqual(
        packet.tribunalPrompt?.options[0].label,
        'Tiếp nhận Quy chế Cư trú',
        'clean option 0 label',
      );
      assertEqual(
        packet.tribunalPrompt?.options[1].choice,
        'PRESENT_RELIC',
        'option 1 is PRESENT_RELIC',
      );
      assertEqual(
        packet.tribunalPrompt?.options[1].label,
        'Trình Lăng Kính Thực Tại',
        'PRESENT_RELIC label verbatim',
      );
      assertEqual(
        packet.tribunalPrompt?.options[2].label,
        'Kháng án mở đường máu',
        'DEFY_TRIBUNAL label verbatim',
      );
      assertEqual(
        packet.roomVisualSummary.hasPeacefulTalkable,
        true,
        'Room 4 ESCORTED shows peaceful talkable legend',
      );
      assertEqual(
        packet.roomVisualSummary.hasHostileBoss,
        false,
        'Room 4 ESCORTED unprovoked hides hostile boss legend',
      );

      // Consumed world_relic -> hides PRESENT_RELIC (2 options), keeps Residency label
      state.inventory = [];
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.tribunalPrompt?.options.length, 2, '2 options when world_relic consumed');
      assertEqual(
        packet.tribunalPrompt?.options[0].label,
        'Tiếp nhận Quy chế Cư trú',
        'clean without relic still offers Residency',
      );

      // civiliansKilled > 0 (even with world_relic back) -> 2 options & switches to Penal servitude label!
      state.inventory = ['world_relic'];
      state.imperialRecord.civiliansKilled = 1;
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.tribunalPrompt?.options.length, 2, '2 options when civiliansKilled > 0');
      assertEqual(
        packet.tribunalPrompt?.options[0].label,
        'Chấp nhận Án Khổ Sai',
        'penal label verbatim when civiliansKilled > 0',
      );
      assertEqual(
        packet.tribunalPrompt?.options[0].note,
        'Gánh án chuộc tội tại biên trấn theo Đế luật',
        'penal note verbatim',
      );

      // Room 4 BREACHED -> magistrate_01 becomes Hostile Boss
      state.checkpointResolution = 'BREACHED';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(
        packet.entityVisuals.magistrate_01.isHostileBoss,
        true,
        'magistrate_01 isHostileBoss when BREACHED',
      );
      assertEqual(
        packet.roomVisualSummary.hasHostileBoss,
        true,
        'Room 4 BREACHED shows Boss legend',
      );
    },
  },
  {
    name: 'Phase 7A v0.5.0: Dual Hub room names, ROOM_CHANGED without pre-BREAK leak, and Hub ROOM_AMBIENT_OBSERVED match STYLE_GLOSSARY 8.1 verbatim',
    run: () => {
      // 1. Direct getRoomName across modes
      assertEqual(
        ps.getRoomName('room_market_street', 'truth'),
        'Phố Giao Thương Nội Thành',
        'market street truth name',
      );
      assertEqual(
        ps.getRoomName('room_penal_outpost', 'truth'),
        'Trạm Biên Ải Khổ Sai',
        'penal outpost truth name',
      );
      assertEqual(
        ps.getRoomName('room_penal_outpost', 'illusion'),
        'Trại Giam Nô Lệ Cốt Ma',
        'penal outpost illusion name',
      );
      assertEqual(
        ps.getRoomName('room_outer_sewer', 'truth'),
        'Hầm Cống Ngoại Vi',
        'outer sewer truth name',
      );
      assertEqual(
        ps.getRoomName('room_outer_sewer', 'illusion'),
        'Hầm Trú Ẩn Đội Kháng Chiến',
        'outer sewer illusion name',
      );

      // 2. DisplayPacket.roomName & ROOM_CHANGED honor filterChoice (no leak at 70-UNDECIDED!)
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.currentRoomId = 'room_outer_sewer';
      state.player.roomId = 'room_outer_sewer';
      state.lucidity = 70;
      state.filterChoice = 'KEEP';
      assertEqual(
        ps.buildDisplayPacket(state, []).roomName,
        'Hầm Trú Ẩn Đội Kháng Chiến',
        'KEEP roomName for outer sewer uses illusion',
      );
      state.filterChoice = 'UNDECIDED';
      assertEqual(
        ps.buildDisplayPacket(state, []).roomName,
        'Hầm Trú Ẩn Đội Kháng Chiến',
        '70-UNDECIDED roomName must NOT leak truth Hub name before BREAK',
      );
      state.filterChoice = 'BREAK';
      assertEqual(
        ps.buildDisplayPacket(state, []).roomName,
        'Hầm Cống Ngoại Vi',
        'BREAK roomName for outer sewer uses truth',
      );

      const [sewerMoveKeep] = ps.translateEvents(
        [
          {
            type: 'ROOM_CHANGED',
            fromRoomId: 'room_inner_court',
            toRoomId: 'room_outer_sewer',
            to: { x: 1, y: 3 },
          },
        ],
        70,
        'KEEP',
      );
      assertEqual(
        sewerMoveKeep.text,
        'Bước qua cánh cửa, tiến vào: Hầm Trú Ẩn Đội Kháng Chiến.',
        'ROOM_CHANGED KEEP uses illusion Hub room name',
      );
      const [sewerMoveBreak] = ps.translateEvents(
        [
          {
            type: 'ROOM_CHANGED',
            fromRoomId: 'room_inner_court',
            toRoomId: 'room_outer_sewer',
            to: { x: 1, y: 3 },
          },
        ],
        75,
        'BREAK',
      );
      assertEqual(
        sewerMoveBreak.text,
        'Bước qua cánh cửa, tiến vào: Hầm Cống Ngoại Vi.',
        'ROOM_CHANGED BREAK uses truth Hub room name',
      );

      // 3. Hub ROOM_AMBIENT_OBSERVED verbatim (market, penal truth/illusion/glitch, sewer truth/illusion/glitch)
      const [marketAmbient] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_market_street', position: { x: 1, y: 3 } }],
        75,
        'BREAK',
      );
      assertEqual(
        marketAmbient.text,
        'Dưới ánh đèn phố đều tăm tắp, thương buôn Nhân Loại và thợ rèn Người Lùn bày hàng dọc lối đi ngay dưới tầm mắt Tuần Vệ Bất Tử đứng gác đầu phố.',
        'room_market_street ambient verbatim',
      );

      const [penalTruth] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_penal_outpost', position: { x: 1, y: 3 } }],
        75,
        'BREAK',
      );
      assertEqual(
        penalTruth.text,
        'Gió biên ải thổi qua dãy rào gỗ nơi đội lính Thú Nhân đang điểm danh phạm nhân khổ sai; ngay cạnh bốt gác là một Tuần Vệ mới bổ sung đứng bất động.',
        'room_penal_outpost truth ambient verbatim',
      );

      const [penalIllusion] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_penal_outpost', position: { x: 1, y: 3 } }],
        70,
        'KEEP',
      );
      assertEqual(
        penalIllusion.text,
        'Khói lạnh bốc lên quanh chuồng sắt nơi lũ cốt ma đang xua kẻ sống ra vùng đất chết.',
        'room_penal_outpost illusion ambient verbatim',
      );

      const [penalGlitch] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_penal_outpost', position: { x: 1, y: 3 } }],
        45,
        'UNDECIDED',
      );
      assertEqual(penalGlitch.isGlitch, true, 'penal glitch sets isGlitch');
      assertEqual(
        penalGlitch.fakeText,
        '[KHÔI PHỤC MÀN CHE: Khói lạnh bốc lên quanh chuồng sắt nơi lũ cốt ma đang xua kẻ sống ra vùng đất chết.]',
        'penal glitch resolved text verbatim',
      );

      const [sewerTruth] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_sewer', position: { x: 1, y: 3 } }],
        75,
        'BREAK',
      );
      assertEqual(
        sewerTruth.text,
        'Mùi rêu ẩm bao trùm căn hầm đá khuất bóng Tuần Vệ; một góc bày hàng lậu của dân cống ngầm, góc đối diện là ánh đèn dầu mờ từ người của Thánh Viện.',
        'room_outer_sewer truth ambient verbatim',
      );

      const [sewerIllusion] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_sewer', position: { x: 1, y: 3 } }],
        70,
        'KEEP',
      );
      assertEqual(
        sewerIllusion.text,
        'Trong căn hầm tránh mắt Quân đoàn Vong cốt, ngọn đèn dầu leo lét soi sáng kho tiếp tế cuối cùng của đội kháng chiến.',
        'room_outer_sewer illusion ambient verbatim',
      );
      assert(
        !sewerIllusion.text.includes('Thánh Viện'),
        'room_outer_sewer illusion ambient never leaks Thánh Viện',
      );

      const [sewerGlitch] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_sewer', position: { x: 1, y: 3 } }],
        45,
        'UNDECIDED',
      );
      assertEqual(sewerGlitch.isGlitch, true, 'sewer glitch sets isGlitch');
      assertEqual(
        sewerGlitch.fakeText,
        '[KHÔI PHỤC MÀN CHE: Trong căn hầm tránh mắt Quân đoàn Vong cốt, ngọn đèn dầu leo lét soi sáng kho tiếp tế cuối cùng của đội kháng chiến.]',
        'sewer glitch resolved text verbatim',
      );
    },
  },
  {
    name: 'Phase 7A v0.5.0: Hub NPC visuals, zero Thánh Viện leak in KEEP/70-UNDECIDED, and all 6 Hub NPC dialogues (including Tier 6 Chúng ta/Ta & undead_outsider)',
    run: () => {
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.currentRoomId = 'room_outer_sewer';
      state.player.roomId = 'room_outer_sewer';
      state.lucidity = 70;
      state.filterChoice = 'KEEP';

      // 1. Even in KEEP, Hub NPCs are peaceful talkable (teal [...]) and NEVER leak Thánh Viện
      const keepPacket = ps.buildDisplayPacket(state, []);
      assertEqual(
        keepPacket.entityVisuals.sanctum_agent_01.isPeacefulTalkable,
        true,
        'sanctum_agent_01 isPeacefulTalkable true in KEEP',
      );
      assertEqual(
        keepPacket.entityVisuals.sewer_broker_01.isPeacefulTalkable,
        true,
        'sewer_broker_01 isPeacefulTalkable true in KEEP',
      );
      assertEqual(
        keepPacket.roomVisualSummary.hasPeacefulTalkable,
        true,
        'outer sewer KEEP shows peaceful talkable legend',
      );
      assertEqual(
        keepPacket.roomVisualSummary.hasRegularEntity,
        false,
        'outer sewer KEEP has no hostile red entities',
      );

      const sanctumKeepInspect = ps.inspectEntity(state, 'sanctum_agent_01')!;
      assertEqual(
        sanctumKeepInspect.displayName,
        'Liên Lạc Viên Kháng Chiến',
        'sanctum_agent_01 KEEP inspect shows illusion name',
      );
      assertEqual(
        sanctumKeepInspect.statusLabel,
        'Hòa bình — Tiếp cận để giao tiếp',
        'sanctum_agent_01 KEEP inspect shows peaceful talk label',
      );
      assert(
        !JSON.stringify(sanctumKeepInspect).includes('Thánh Viện'),
        'sanctum_agent_01 KEEP inspect never leaks Thánh Viện',
      );

      // 70-UNDECIDED guard
      state.filterChoice = 'UNDECIDED';
      const sanctumThresholdInspect = ps.inspectEntity(state, 'sanctum_agent_01')!;
      assertEqual(
        sanctumThresholdInspect.displayName,
        'Liên Lạc Viên Kháng Chiến',
        'sanctum_agent_01 70-UNDECIDED inspect never leaks Thánh Viện before BREAK',
      );

      // BREAK reveals Phái Viên Ngầm Thánh Viện
      state.filterChoice = 'BREAK';
      const sanctumBreakInspect = ps.inspectEntity(state, 'sanctum_agent_01')!;
      assertEqual(
        sanctumBreakInspect.displayName,
        'Phái Viên Ngầm Thánh Viện',
        'sanctum_agent_01 BREAK inspect reveals truth name',
      );

      // 2. All 6 Hub NPC dialogues verbatim per STYLE_GLOSSARY 8.2
      const [smithCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'dwarf_smith_01', hasBadge: false, legalStatus: 'CITIZEN' }],
        75,
        'BREAK',
      );
      assertEqual(
        smithCitizen.text,
        'Thợ Rèn Trưởng Người Lùn: "Tôi không rảnh bàn chuyện ai ngồi trên ngai, lữ khách. Còn các ngài Tuần vệ giữ yên đường buôn thì lò rèn của tôi còn đỏ lửa — ngoài Biên Trấn Bỏ Hoang hay vướng mảnh tinh thể lạ làm loạn mắt lính gác, khuân về được thì tôi trả bạc sòng phẳng."',
        'dwarf_smith_01 CITIZEN dialogue verbatim',
      );

      const [smithEnvoy] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'dwarf_smith_01', hasBadge: false, legalStatus: 'ENVOY' }],
        75,
        'BREAK',
      );
      assertEqual(
        smithEnvoy.text,
        'Thợ Rèn Trưởng Người Lùn: "Hồ sơ mật Thượng đỉnh đã nhắn Đặc sứ tạm lưu chân phố chợ chờ trình diện ở Sảnh Pháp Chế. Cần lương thảo hay nghỉ sức trước khi ra Biên Trấn Bỏ Hoang thu hồi mảnh tinh thể rạn, tôi phục vụ đúng giá."',
        'dwarf_smith_01 ENVOY dialogue verbatim',
      );

      const [guardCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'market_guard_01', hasBadge: false, legalStatus: 'CITIZEN' }],
        75,
        'BREAK',
      );
      assert(
        guardCitizen.text.startsWith('Tuần Vệ Đầu Phố: "Khu phố giao thương thuộc diện bảo hộ cấp một.'),
        'market_guard_01 CITIZEN dialogue',
      );

      const [guardEnvoy] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'market_guard_01', hasBadge: false, legalStatus: 'ENVOY' }],
        75,
        'BREAK',
      );
      assertEqual(
        guardEnvoy.text,
        'Tuần Vệ Đầu Phố: "Quy chế Đặc sứ đã được xác nhận. Phố giao thương an toàn — mật lệnh Thượng đỉnh sẽ chuyển tới khi Sảnh Pháp Chế mở phiên."',
        'market_guard_01 ENVOY dialogue verbatim',
      );

      const [wardenConvict] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'beast_warden_01', hasBadge: false, legalStatus: 'CONVICT' }],
        75,
        'BREAK',
      );
      assertEqual(
        wardenConvict.text,
        'Đội Trưởng Biên Ải Thú Nhân: "Đừng nhìn cái cùm sắt rồi trách Đế luật, phạm nhân. Trước thời các ngài Bất tử, đám quý tộc nhân loại treo đầu tộc ta ngoài cổng thành còn chẳng cần mở phiên xử — cầm khẩu phần rồi ra Biên Trấn Bỏ Hoang dọn bọn đào tẩu, thu mảnh dị vật về là đủ hạn ngạch xóa án."',
        'beast_warden_01 CONVICT dialogue verbatim',
      );

      const [wardenCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'beast_warden_01', hasBadge: false, legalStatus: 'CITIZEN' }],
        75,
        'BREAK',
      );
      assertEqual(
        wardenCitizen.text,
        'Đội Trưởng Biên Ải Thú Nhân: "Lữ khách xuống tận trạm biên ải làm gì? Muốn mua khẩu phần hay ra Biên Trấn Bỏ Hoang dọn mảnh dị vật gây nhiễu thì cứ qua cổng Đông — tôi ghi sổ công vụ sòng phẳng."',
        'beast_warden_01 CITIZEN dialogue verbatim',
      );

      const [penalGuardBreak] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'penal_guard_01', hasBadge: false, legalStatus: 'CONVICT' }],
        75,
        'BREAK',
      );
      assertEqual(
        penalGuardBreak.text,
        'Tuần Vệ Tân Tuyển: "Biên chế biên trấn đang thi hành nhiệm vụ. Tuân thủ điều lệnh của Đội Trưởng Biên Ải — không được vượt rào khi chưa có lệnh."',
        'penal_guard_01 BREAK dialogue verbatim',
      );

      const [brokerBreak] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sewer_broker_01', hasBadge: false, legalStatus: 'OUTLAW' }],
        75,
        'BREAK',
      );
      assert(
        brokerBreak.text.startsWith('Kẻ Môi Giới Cống Ngầm: "Tôi không hỏi lữ khách giết ai trên kia'),
        'sewer_broker_01 BREAK dialogue',
      );

      const [brokerKeep] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sewer_broker_01', hasBadge: false, legalStatus: 'OUTLAW' }],
        70,
        'KEEP',
      );
      assertEqual(
        brokerKeep.text,
        'Tay Buôn Hầm Ngầm: "Tôi chỉ buôn lương khô và chỗ ngả lưng tránh mắt Quân đoàn Vong cốt, lữ khách. Có bạc thì đổi đồ, còn muốn nhận lệnh thanh tẩy hay nộp Mảnh Đá Tà Khí thì sang góc kia gặp Liên Lạc Viên Kháng Chiến."',
        'sewer_broker_01 KEEP dialogue verbatim',
      );
      assert(!brokerKeep.text.includes('Thánh Viện'), 'sewer_broker_01 KEEP never leaks Thánh Viện');

      // 3. sanctum_agent_01 Tier 6 pronoun shift: KEEP (Chúng ta – Ngươi, zero Thánh Viện) vs BREAK (Ta – Ngươi) vs undead_outsider
      const [sanctumKeep] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sanctum_agent_01', hasBadge: false, raceId: 'human', legalStatus: 'OUTLAW' }],
        70,
        'KEEP',
        'human',
      );
      assertEqual(
        sanctumKeep.text,
        'Liên Lạc Viên Kháng Chiến: "Mừng ngươi thoát khỏi bẫy của lũ vong cốt. Cầm lấy tiếp tế đi — Vương triều Xác chết vẫn đang giam giữ Mảnh Đá Tà Khí ngoài Biên Trấn Bỏ Hoang, chúng ta cần ngươi thu hồi trước khi lũ cốt ma kịp dựng lại tế lễ."',
        'sanctum_agent_01 KEEP dialogue uses Chúng ta – Ngươi verbatim',
      );
      assert(!sanctumKeep.text.includes('Thánh Viện'), 'sanctum_agent_01 KEEP never leaks Thánh Viện');

      const [sanctumBreakHuman] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sanctum_agent_01', hasBadge: false, raceId: 'human', legalStatus: 'OUTLAW' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        sanctumBreakHuman.text,
        'Phái Viên Ngầm Thánh Viện: "Ngươi xé được Màn Che mà vẫn sống bước xuống đây sao? Đừng nhìn ta bằng ánh mắt đó — không bẩn tay thì người sống mãi mãi chỉ là đám cừu đóng thuế trong chuồng của người chết. Cầm tiếp tế rồi ra Biên Trấn Bỏ Hoang lấy mảnh Báu Vật về cho ta."',
        'sanctum_agent_01 BREAK human uses Ta – Ngươi verbatim',
      );

      const [sanctumBreakUndead] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sanctum_agent_01', hasBadge: false, raceId: 'undead_outsider', legalStatus: 'OUTLAW' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        sanctumBreakUndead.text,
        'Phái Viên Ngầm Thánh Viện: "Thứ thân xác lạnh ngắt của ngươi khiến ta ghê tởm... nhưng ít ra ngươi không mang xích Đế luật. Đừng hiểu lầm — ta chỉ cấp tiếp tế để ngươi ra Biên Trấn Bỏ Hoang mang mảnh Báu Vật về phá sập hàng rào trên kia."',
        'sanctum_agent_01 BREAK undead_outsider dialogue verbatim',
      );
      assert(!sanctumBreakUndead.text.includes('""'), 'no double quotes in Hub NPC dialogue');
    },
  },
  {
    name: 'Phase 7A v0.5.0: TRIBUNAL_TRANSITIONED, 4 new GATE_LOCKED reasons, INVENTORY_FULL, Hub economy events, and border_ration_pack DisplayItem',
    run: () => {
      // 1. TRIBUNAL_TRANSITIONED (all 4 resolutions + KEEP/BREAK OUTLAW_ESCAPE)
      const [citLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_TRANSITIONED', resolution: 'CITIZEN', toRoomId: 'room_market_street', to: { x: 1, y: 3 }, silverGranted: 25 }],
        75,
        'BREAK',
      );
      assertEqual(
        citLog.text,
        'Con dấu Pháp Đình đóng xuống trang giấy da. Đế luật cấp quy chế Công dân Dị giới cùng 25 Bạc định cư — cổng Đông mở lối dẫn ngươi thẳng vào Phố Giao Thương Nội Thành.',
        'TRIBUNAL_TRANSITIONED CITIZEN verbatim',
      );

      const [envoyLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_TRANSITIONED', resolution: 'ENVOY', toRoomId: 'room_market_street', to: { x: 1, y: 3 }, silverGranted: 40 }],
        75,
        'BREAK',
      );
      assertEqual(
        envoyLog.text,
        'Ánh sáng nguyên bản từ Lăng Kính Thực Tại khiến Phán Quan lập hồ sơ mật gửi Thượng đỉnh. Đế luật cấp 40 Bạc công phí Đặc sứ — mời ngươi tạm lưu chân tại Phố Giao Thương Nội Thành chờ buổi trình diện.',
        'TRIBUNAL_TRANSITIONED ENVOY verbatim',
      );

      const [convictLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_TRANSITIONED', resolution: 'CONVICT', toRoomId: 'room_penal_outpost', to: { x: 1, y: 3 }, silverGranted: 15 }],
        75,
        'BREAK',
      );
      assertEqual(
        convictLog.text,
        'Bản án khổ sai biên trấn được đóng dấu xác nhận. Hai hàng Tuần vệ áp giải ngươi ra Trạm Biên Ải Khổ Sai kèm 15 Bạc tiếp tế tối thiểu để bắt đầu hạn ngạch chuộc tội.',
        'TRIBUNAL_TRANSITIONED CONVICT verbatim',
      );

      const [outlawBreakLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_TRANSITIONED', resolution: 'OUTLAW_ESCAPE', toRoomId: 'room_outer_sewer', to: { x: 1, y: 3 }, silverGranted: 20 }],
        75,
        'BREAK',
      );
      assertEqual(
        outlawBreakLog.text,
        'Phán Quan Pháp Chế gục ngã giữa hồi chuông giới nghiêm vang dội khắp Nội Thành. Giữa cơn hỗn loạn, ngươi vơ vội 20 Bạc rồi lao qua lối cống vỡ bên hông sảnh, rơi thẳng xuống Hầm Cống Ngoại Vi.',
        'TRIBUNAL_TRANSITIONED OUTLAW_ESCAPE BREAK verbatim',
      );

      const [outlawKeepLog] = ps.translateEvents(
        [{ type: 'TRIBUNAL_TRANSITIONED', resolution: 'OUTLAW_ESCAPE', toRoomId: 'room_outer_sewer', to: { x: 1, y: 3 }, silverGranted: 20 }],
        70,
        'KEEP',
      );
      assertEqual(
        outlawKeepLog.text,
        '[HỆ THỐNG]: Đại Tư Tế Vong Cốt đã bị thanh tẩy! Phát hiện Quân đoàn Vong cốt bao vây đại sảnh — thu hồi 20 Bạc chiến lợi phẩm và rút gấp qua lối ngầm xuống Hầm Trú Ẩn Đội Kháng Chiến!',
        'TRIBUNAL_TRANSITIONED OUTLAW_ESCAPE KEEP verbatim',
      );

      // 2. 4 new GATE_LOCKED reasons
      const [tribunalConcluded] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_market_street', reason: 'TRIBUNAL_CONCLUDED' }],
        75,
        'BREAK',
      );
      assertEqual(
        tribunalConcluded.text,
        'Cổng Tiền Sảnh Pháp Đình đã đóng chốt sau khi tuyên án — không được tự ý quay lại.',
        'GATE_LOCKED TRIBUNAL_CONCLUDED verbatim',
      );

      const [convictBarred] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_penal_outpost', reason: 'CONVICT_BARRED' }],
        75,
        'BREAK',
      );
      assertEqual(
        convictBarred.text,
        'Tuần vệ cổng Nội Thành chặn bước: Phạm nhân đang mang án khổ sai không được phép tiến vào Phố Giao Thương trước khi xóa án tích.',
        'GATE_LOCKED CONVICT_BARRED verbatim',
      );

      const [outlawLockTruth] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_outer_sewer', reason: 'OUTLAW_LOCKDOWN' }],
        75,
        'BREAK',
      );
      assertEqual(
        outlawLockTruth.text,
        'Lệnh truy nã tối cao đang phong tỏa lối lên mặt đất — bước ra khỏi Hầm Cống lúc này là tự nộp mạng cho Tuần vệ.',
        'GATE_LOCKED OUTLAW_LOCKDOWN BREAK verbatim',
      );

      const [outlawLockKeep] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_outer_sewer', reason: 'OUTLAW_LOCKDOWN' }],
        70,
        'KEEP',
      );
      assertEqual(
        outlawLockKeep.text,
        '[HỆ THỐNG]: Lối lên sào huyệt Nội thành đang bị Quân đoàn Vong cốt phong tỏa dày đặc — hãy di chuyển theo tuyến ngầm tới vùng biên!',
        'GATE_LOCKED OUTLAW_LOCKDOWN KEEP verbatim',
      );

      const [unbriefedTruth] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_market_street', reason: 'EXPEDITION_UNBRIEFED' }],
        75,
        'BREAK',
      );
      assertEqual(
        unbriefedTruth.text,
        'Chưa nhận ủy thác hay lệnh di chuyển ngoài thành — hãy nói chuyện với người phụ trách trong khu vực trước khi tiến ra Biên Trấn Bỏ Hoang.',
        'GATE_LOCKED EXPEDITION_UNBRIEFED BREAK verbatim',
      );

      const [unbriefedKeep] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_outer_sewer', reason: 'EXPEDITION_UNBRIEFED' }],
        70,
        'KEEP',
      );
      assertEqual(
        unbriefedKeep.text,
        '[HỆ THỐNG]: Chưa nhận chỉ thị nhiệm vụ tại căn hầm — hãy gặp Liên Lạc Viên Kháng Chiến hoặc Tay Buôn Hầm Ngầm trước khi xuất phát!',
        'GATE_LOCKED EXPEDITION_UNBRIEFED KEEP verbatim',
      );

      // 3. INVENTORY_FULL & Hub economy + departure logs
      const [bagFullTruth] = ps.translateEvents(
        [{ type: 'INVENTORY_FULL', maxSlots: 6 }],
        75,
        'BREAK',
      );
      assertEqual(
        bagFullTruth.text,
        'Hành trang đã đầy (6/6 ô) — không thể mang thêm vật phẩm.',
        'INVENTORY_FULL BREAK verbatim',
      );

      const [bagFullKeep] = ps.translateEvents(
        [{ type: 'INVENTORY_FULL', maxSlots: 6 }],
        70,
        'KEEP',
      );
      assertEqual(
        bagFullKeep.text,
        '[HỆ THỐNG]: Hành trang đã đạt giới hạn 6/6 ô — hãy sử dụng bớt vật phẩm trước khi thu hồi.',
        'INVENTORY_FULL KEEP verbatim',
      );

      const [buyTruth] = ps.translateEvents(
        [{ type: 'HUB_RATION_BOUGHT', entityId: 'dwarf_smith_01', itemId: 'border_ration_pack', cost: 15, remainingSilver: 10 }],
        75,
        'BREAK',
      );
      assertEqual(
        buyTruth.text,
        'Mua Gói Lương Khô & Dược Cốt Biên Trấn (-15 Bạc).',
        'HUB_RATION_BOUGHT BREAK verbatim',
      );

      const [buyKeep] = ps.translateEvents(
        [{ type: 'HUB_RATION_BOUGHT', entityId: 'sewer_broker_01', itemId: 'border_ration_pack', cost: 15, remainingSilver: 5 }],
        70,
        'KEEP',
      );
      assertEqual(
        buyKeep.text,
        'Đổi Bọc Tế Phẩm Hỗn Tạp (-15 Bạc).',
        'HUB_RATION_BOUGHT KEEP verbatim',
      );

      const [claimTruth] = ps.translateEvents(
        [{ type: 'HUB_SUPPLY_CLAIMED', entityId: 'beast_warden_01', itemId: 'border_ration_pack' }],
        75,
        'BREAK',
      );
      assertEqual(
        claimTruth.text,
        'Nhận tiếp tế miễn phí: Gói Lương Khô & Dược Cốt Biên Trấn.',
        'HUB_SUPPLY_CLAIMED BREAK verbatim',
      );

      const [claimKeep] = ps.translateEvents(
        [{ type: 'HUB_SUPPLY_CLAIMED', entityId: 'sanctum_agent_01', itemId: 'border_ration_pack' }],
        70,
        'KEEP',
      );
      assertEqual(
        claimKeep.text,
        'Nhận tiếp tế kháng chiến: Bọc Tế Phẩm Hỗn Tạp.',
        'HUB_SUPPLY_CLAIMED KEEP verbatim',
      );

      const [restTruth] = ps.translateEvents(
        [{ type: 'HUB_RESTED', entityId: 'dwarf_smith_01', cost: 10, healAmount: 40, playerHp: 110, maxHp: 110, remainingSilver: 15, playerPosition: { x: 4, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        restTruth.text,
        'Nghỉ chân hồi phục đầy 110 HP (-10 Bạc).',
        'HUB_RESTED BREAK verbatim',
      );

      const [restKeep] = ps.translateEvents(
        [{ type: 'HUB_RESTED', entityId: 'sewer_broker_01', cost: 10, healAmount: 40, playerHp: 130, maxHp: 130, remainingSilver: 10, playerPosition: { x: 2, y: 3 } }],
        70,
        'KEEP',
      );
      assertEqual(
        restKeep.text,
        'Tạm ẩn mình phục hồi đầy 130 HP (-10 Bạc).',
        'HUB_RESTED KEEP verbatim',
      );

      const [departTruth] = ps.translateEvents(
        [{ type: 'EXPEDITION_DEPARTED', fromRoomId: 'room_market_street', legalStatus: 'ENVOY' }],
        75,
        'BREAK',
      );
      assertEqual(
        departTruth.text,
        'Bước qua cổng Đông, rời khỏi vòng kiểm soát Nội Thành để tiến về Biên Trấn Bỏ Hoang.',
        'EXPEDITION_DEPARTED BREAK verbatim',
      );

      const [departKeep] = ps.translateEvents(
        [{ type: 'EXPEDITION_DEPARTED', fromRoomId: 'room_outer_sewer', legalStatus: 'OUTLAW' }],
        70,
        'KEEP',
      );
      assertEqual(
        departKeep.text,
        '[HỆ THỐNG]: Rời khỏi hầm trú ẩn — bắt đầu chiến dịch thanh tẩy tại Biên Trấn Bỏ Hoang!',
        'EXPEDITION_DEPARTED KEEP verbatim',
      );

      const silentHubLogs = ps.translateEvents(
        [
          { type: 'HUB_SERVICE_OPENED', entityId: 'dwarf_smith_01' },
          { type: 'HUB_SERVICE_CLOSED', entityId: 'dwarf_smith_01' },
        ],
        75,
        'BREAK',
      );
      assertEqual(silentHubLogs.length, 0, 'HUB_SERVICE_OPENED/CLOSED do not emit noisy log entries');

      // 4. border_ration_pack DisplayItem (+10 Thích Nghi for human -> 45 HP; 35 HP for others)
      const [humanRation] = ps.getDisplayInventory(['border_ration_pack'], 75, 'BREAK', 'human');
      assertEqual(humanRation.name, 'Gói Lương Khô & Dược Cốt Biên Trấn', 'border_ration_pack truth name');
      assertEqual(humanRation.effectiveHealAmount, 45, 'human border_ration_pack effective 45 HP');
      assertEqual(humanRation.actionLabel, 'Sử dụng (+45 HP · 1 lượt)', 'human ration actionLabel');
      assert(humanRation.description.endsWith(' (+10 Thích Nghi)'), 'human ration appends Thích Nghi');

      const [keepRation] = ps.getDisplayInventory(['border_ration_pack'], 70, 'KEEP', 'dark_elf');
      assertEqual(keepRation.name, 'Bọc Tế Phẩm Hỗn Tạp', 'border_ration_pack illusion name');
      assertEqual(keepRation.effectiveHealAmount, 35, 'dark_elf border_ration_pack effective 35 HP');
      assertEqual(keepRation.actionLabel, 'Sử dụng (+35 HP · 1 lượt)', 'dark_elf ration actionLabel');
    },
  },
  {
    name: 'Phase 7A v0.5.0: DisplayPacket.inventoryHeaderLabel & hubPrompt labels/disabled reasons across all 4 Hub reps',
    run: () => {
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();

      // 1. Initial inventoryHeaderLabel
      let packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.inventoryHeaderLabel, 'HÀNH TRANG (1/6) · 0 Bạc', 'initial inventory header');
      assertEqual(packet.hubPrompt, null, 'hubPrompt null when no Hub NPC active');

      // 2. dwarf_smith_01 (ENVOY, 40 Bạc, full HP): BUY_RATION enabled, REST_HEAL disabled ('HP đã đầy'), CLOSE enabled
      state.currentRoomId = 'room_market_street';
      state.player.roomId = 'room_market_street';
      state.filterChoice = 'BREAK';
      state.legalStatus = 'ENVOY';
      state.silver = 40;
      state.activeHubNpcId = 'dwarf_smith_01';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.inventoryHeaderLabel, 'HÀNH TRANG (1/6) · 40 Bạc', 'header updates with silver');
      assertEqual(packet.hubPrompt?.npcName, 'Thợ Rèn Trưởng Người Lùn', 'smith npcName');
      assertEqual(packet.hubPrompt?.options.length, 3, 'smith offers BUY, REST, CLOSE');
      assertEqual(
        packet.hubPrompt?.options[0].label,
        'Mua tiếp tế — 15 Bạc · +35 HP',
        'smith BUY truth label verbatim',
      );
      assertEqual(packet.hubPrompt?.options[0].disabled, false, 'smith BUY enabled with 40 Bạc');
      assertEqual(
        packet.hubPrompt?.options[1].label,
        'Nghỉ hồi sức — 10 Bạc · Đầy HP',
        'smith REST label verbatim',
      );
      assertEqual(packet.hubPrompt?.options[1].disabled, true, 'smith REST disabled at full HP');
      assertEqual(packet.hubPrompt?.options[1].disabledReason, 'HP đã đầy', 'REST full HP reason verbatim');
      assertEqual(packet.hubPrompt?.options[2].label, 'Rời đi', 'CLOSE label verbatim');

      // Low silver + wounded -> BUY & REST both show 'Không đủ Bạc'
      state.silver = 5;
      state.player.hp = 50;
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.options[0].disabledReason, 'Không đủ Bạc', 'BUY no silver reason');
      assertEqual(packet.hubPrompt?.options[1].disabledReason, 'Không đủ Bạc', 'REST no silver reason');

      // Enough silver + full bag 6/6 -> BUY shows 'Túi đồ đầy 6/6', REST enabled
      state.silver = 25;
      state.inventory = ['world_relic', 'warm_bread', 'warm_bread', 'warm_bread', 'warm_bread', 'warm_bread'];
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.inventoryHeaderLabel, 'HÀNH TRANG (6/6) · 25 Bạc', 'full bag header');
      assertEqual(packet.hubPrompt?.options[0].disabledReason, 'Túi đồ đầy 6/6', 'BUY full bag reason');
      assertEqual(packet.hubPrompt?.options[1].disabled, false, 'REST enabled when wounded with 25 Bạc');

      // 3. beast_warden_01: CONVICT gets CLAIM_FREE_SUPPLY (4 options); CITIZEN does NOT (3 options)
      state.currentRoomId = 'room_penal_outpost';
      state.player.roomId = 'room_penal_outpost';
      state.activeHubNpcId = 'beast_warden_01';
      state.legalStatus = 'CONVICT';
      state.inventory = ['world_relic'];
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.options.length, 4, 'warden CONVICT offers CLAIM + BUY + REST + CLOSE');
      assertEqual(
        packet.hubPrompt?.options[0].label,
        'Nhận tiếp tế — 0 Bạc · 1 lần',
        'CLAIM label verbatim',
      );
      assertEqual(packet.hubPrompt?.options[0].disabled, false, 'CONVICT CLAIM enabled before claiming');

      state.claimedFreeSupplyIds = ['beast_warden_01'];
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.options[0].disabled, true, 'CLAIM disabled after claiming');
      assertEqual(
        packet.hubPrompt?.options[0].disabledReason,
        'Đã nhận tiếp tế',
        'CLAIM already claimed reason verbatim',
      );

      state.legalStatus = 'CITIZEN';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.options.length, 3, 'warden CITIZEN omits CLAIM_FREE_SUPPLY');

      // 4. sewer_broker_01 in KEEP uses illusion BUY label ('Đổi Bọc Tế Phẩm — 15 Bạc · +35 HP')
      state.currentRoomId = 'room_outer_sewer';
      state.player.roomId = 'room_outer_sewer';
      state.legalStatus = 'OUTLAW';
      state.filterChoice = 'KEEP';
      state.activeHubNpcId = 'sewer_broker_01';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.npcName, 'Tay Buôn Hầm Ngầm', 'broker KEEP npcName');
      assertEqual(
        packet.hubPrompt?.options[0].label,
        'Đổi Bọc Tế Phẩm — 15 Bạc · +35 HP',
        'broker KEEP BUY label verbatim',
      );

      // 5. sanctum_agent_01 offers ONLY CLAIM_FREE_SUPPLY + CLOSE (never BUY/REST) and zero Thánh Viện leak in KEEP
      state.activeHubNpcId = 'sanctum_agent_01';
      state.claimedFreeSupplyIds = [];
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.npcName, 'Liên Lạc Viên Kháng Chiến', 'sanctum KEEP npcName');
      assertEqual(packet.hubPrompt?.options.length, 2, 'sanctum offers ONLY CLAIM + CLOSE');
      assertEqual(packet.hubPrompt?.options[0].choice, 'CLAIM_FREE_SUPPLY', 'sanctum option 0 is CLAIM');
      assertEqual(packet.hubPrompt?.options[1].choice, 'CLOSE_HUB_MENU', 'sanctum option 1 is CLOSE');
      assert(
        !JSON.stringify(packet.hubPrompt).includes('Thánh Viện'),
        'sanctum KEEP hubPrompt never leaks Thánh Viện',
      );

      state.filterChoice = 'BREAK';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.hubPrompt?.npcName, 'Phái Viên Ngầm Thánh Viện', 'sanctum BREAK npcName');
    },
  },
  {
    name: 'Phase 7B v0.5.1: room_abandoned_border ambient (truth/illusion/glitch), roomGridSize (8 vs 10), border_stele_200 OBJECT_INSPECTED & inspectEntity (0% leak in KEEP/70-UNDECIDED)',
    run: () => {
      // 1. room_abandoned_border ROOM_AMBIENT_OBSERVED verbatim across truth, illusion, glitch, and 70-UNDECIDED
      const [borderTruth] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_abandoned_border', position: { x: 1, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        borderTruth.text,
        'Những mái nhà sập một nửa từ biến cố hai trăm năm trước phủ đầy cỏ dại; giữa bãi đá hoang có tấm bia Pháp Đình sứt mẻ và bóng kẻ đào tẩu lẩn khuất.',
        'room_abandoned_border ambient BREAK verbatim per STYLE_GLOSSARY 8.1',
      );
      assertEqual(borderTruth.isTruth, true, 'border BREAK ambient isTruth');

      const [borderKeep] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_abandoned_border', position: { x: 1, y: 4 } }],
        70,
        'KEEP',
      );
      assertEqual(
        borderKeep.text,
        'Đống tro tàn của một ngôi làng bị Vương triều Xác chết hủy diệt trải dài trước mắt; hơi lạnh dị thường tỏa ra từ sâu trong phế tích.',
        'room_abandoned_border ambient KEEP verbatim per STYLE_GLOSSARY 8.1',
      );

      const [borderUndecided70] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_abandoned_border', position: { x: 1, y: 4 } }],
        70,
        'UNDECIDED',
      );
      assertEqual(
        borderUndecided70.text,
        borderKeep.text,
        '70-UNDECIDED guards border ambient against truth leak',
      );

      const [borderGlitch] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_abandoned_border', position: { x: 1, y: 4 } }],
        45,
        'UNDECIDED',
      );
      assertEqual(borderGlitch.isGlitch, true, 'border ambient glitches at 30-69');
      assertEqual(borderGlitch.trueText, borderTruth.text, 'glitch trueText matches BREAK');
      assertEqual(
        borderGlitch.fakeText,
        '[KHÔI PHỤC MÀN CHE: Đống tro tàn của một ngôi làng bị Vương triều Xác chết hủy diệt trải dài trước mắt; hơi lạnh dị thường tỏa ra từ sâu trong phế tích.]',
        'border ambient glitch resolved text verbatim',
      );

      // 2. DisplayPacket.roomGridSize (8 vs 10) & roomVisualSummary.hasInteractableObject
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      let packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.roomGridSize, 8, 'room_outpost roomGridSize is 8');
      assertEqual(packet.roomVisualSummary.hasInteractableObject, false, 'room_outpost has no stele');

      state.currentRoomId = 'room_abandoned_border';
      state.player.roomId = 'room_abandoned_border';
      state.filterChoice = 'BREAK';
      state.legalStatus = 'CITIZEN';
      packet = ps.buildDisplayPacket(state, []);
      assertEqual(packet.roomName, 'Biên Trấn Bỏ Hoang', 'border roomName');
      assertEqual(packet.roomGridSize, 10, 'room_abandoned_border roomGridSize is 10');
      assertEqual(packet.roomVisualSummary.hasInteractableObject, true, 'border summary detects stele');
      assertEqual(packet.entityVisuals.border_stele_200?.isInteractableObject, true, 'stele visual flagged');
      assertEqual(packet.entityVisuals.border_stele_200?.isPeacefulTalkable, false, 'stele not talkable');
      assertEqual(packet.entityVisuals.border_stele_200?.isHostileBoss, false, 'stele not boss');

      // 3. inspectEntity on border_stele_200 across BREAK, KEEP, 70-UNDECIDED, and 45-glitch
      const steleBreak = ps.inspectEntity(state, 'border_stele_200');
      assertEqual(steleBreak?.displayName, 'Bia Ghi Án Biên Trấn Cũ', 'stele BREAK name');
      assertEqual(steleBreak?.statusLabel, 'Vật thể khảo cổ — Bước chạm để đọc', 'stele statusLabel');
      assertEqual(steleBreak?.isInteractableObject, true, 'stele inspect flagged isInteractableObject');
      assertEqual(steleBreak?.isPeacefulTalkable, false, 'stele inspect not talkable');

      state.filterChoice = 'KEEP';
      const steleKeep = ps.inspectEntity(state, 'border_stele_200');
      assertEqual(steleKeep?.displayName, 'Bia Tế Vong Linh', 'stele KEEP name');
      assertEqual(steleKeep?.isInteractableObject, true, 'stele KEEP isInteractableObject');

      state.filterChoice = 'UNDECIDED';
      state.lucidity = 70;
      const steleUndecided70 = ps.inspectEntity(state, 'border_stele_200');
      assertEqual(steleUndecided70?.displayName, 'Bia Tế Vong Linh', 'stele 70-UNDECIDED does not leak truth name');

      state.lucidity = 45;
      const steleGlitch = ps.inspectEntity(state, 'border_stele_200');
      assertEqual(steleGlitch?.isGlitching, true, 'stele 45-UNDECIDED glitches');
      assertEqual(steleGlitch?.glitchTruthName, 'Bia Ghi Án Biên Trấn Cũ', 'stele glitchTruthName set');

      // 4. OBJECT_INSPECTED verbatim across BREAK, KEEP, and 70-UNDECIDED
      const [steleLogBreak] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'border_stele_200', roomId: 'room_abandoned_border', position: { x: 3, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        steleLogBreak.text,
        `Bia Ghi Án Biên Trấn Cũ: "Bia đá dựng theo lệnh Pháp Đình hai trăm năm trước, ghi số thường dân thiệt mạng trong vụ xâm nhập đầu tiên. Dòng cuối khắc gọn: 'Kẻ dị giới chịu thuật che mắt của Thánh Viện, đã xử trảm tại chỗ.'"`,
        'OBJECT_INSPECTED BREAK verbatim per STYLE_GLOSSARY 8.2',
      );
      assertEqual(steleLogBreak.isTruth, true, 'OBJECT_INSPECTED BREAK isTruth');

      const [steleLogKeep] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'border_stele_200', roomId: 'room_abandoned_border', position: { x: 3, y: 4 } }],
        70,
        'KEEP',
      );
      assertEqual(
        steleLogKeep.text,
        'Bia Tế Vong Linh: "Tấm bia đen sạm khắc danh sách những kẻ sống bị Vương triều Xác chết bắt làm vật tế. Vết đục sâu ở chân bia trông như dấu cào tuyệt vọng trước giờ chết."',
        'OBJECT_INSPECTED KEEP verbatim per STYLE_GLOSSARY 8.2',
      );
      assert(!steleLogKeep.text.includes('Thánh Viện'), 'OBJECT_INSPECTED KEEP never leaks Thánh Viện');

      const [steleLogUndecided70] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'border_stele_200', roomId: 'room_abandoned_border', position: { x: 3, y: 4 } }],
        70,
        'UNDECIDED',
      );
      assertEqual(steleLogUndecided70.text, steleLogKeep.text, 'OBJECT_INSPECTED 70-UNDECIDED guards truth');
    },
  },
  {
    name: 'Phase 7B v0.5.1: RELIC_SHARD_GLITCHED verbatim, NPC_ATTACKED_NPC dual names, border_patrol_01 talk/visuals, ruin_deserter 2-beat Tier 7 dialogues, and new DisplayItems',
    run: () => {
      // 1. RELIC_SHARD_GLITCHED verbatim per STYLE_GLOSSARY 8.3
      const [shardGlitch] = ps.translateEvents(
        [{ type: 'RELIC_SHARD_GLITCHED', itemId: 'shattered_relic_shard' }],
        70,
        'KEEP',
      );
      assertEqual(
        shardGlitch.text,
        "[CẢNH BÁO]: Tín hiệu nhiễu từ Mảnh Đá Tà Khí... '...kẻ dị giới chịu thuật che mắt của Thánh Viện...' [KHÔI PHỤC MÀN CHE]: Vật phẩm tà khí đang gây loạn thị giác — mau đưa về Hầm Trú Ẩn Đội Kháng Chiến!",
        'RELIC_SHARD_GLITCHED text verbatim per STYLE_GLOSSARY 8.3',
      );
      assertEqual(shardGlitch.isGlitch, true, 'RELIC_SHARD_GLITCHED isGlitch true');
      assertEqual(shardGlitch.isWarning ?? false, false, 'RELIC_SHARD_GLITCHED omits isWarning so 2.7s glitch animation runs');
      assertEqual(shardGlitch.noPrefix, true, 'RELIC_SHARD_GLITCHED noPrefix true');

      // 2. NPC_ATTACKED_NPC dual names across BREAK, KEEP, and 45-glitch
      const npcEvent = {
        type: 'NPC_ATTACKED_NPC' as const,
        attackerId: 'border_patrol_01',
        targetId: 'ruin_deserter_01',
        damage: 15,
        targetRemainingHp: 40,
        attackerPosition: { x: 5, y: 2 },
        targetPosition: { x: 6, y: 2 },
      };
      const [npcTruth] = ps.translateEvents([npcEvent], 75, 'BREAK');
      assertEqual(
        npcTruth.text,
        '[Tuần Vệ Tuần Tra Biên Ải tấn công Kẻ Đào Tẩu Phế Tích, gây 15 sát thương!]',
        'NPC_ATTACKED_NPC BREAK uses truth names',
      );
      const [npcKeep] = ps.translateEvents([npcEvent], 70, 'KEEP');
      assertEqual(
        npcKeep.text,
        '[Lính Gác Vong Cốt tấn công Kẻ Săn Xác Điên Loạn, gây 15 sát thương!]',
        'NPC_ATTACKED_NPC KEEP uses illusion names',
      );
      const [npcGlitch] = ps.translateEvents([npcEvent], 45, 'UNDECIDED');
      assertEqual(npcGlitch.isGlitch, true, 'NPC_ATTACKED_NPC glitches at 45');
      assertEqual(
        npcGlitch.fakeText,
        '[KHÔI PHỤC MÀN CHE: Lính Gác Vong Cốt tấn công Kẻ Săn Xác Điên Loạn, gây 15 sát thương!]',
        'NPC_ATTACKED_NPC glitch resolved text',
      );

      // 3. border_patrol_01 talkable for CITIZEN/ENVOY/CONVICT vs hostile for OUTLAW, plus TALK log
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.currentRoomId = 'room_abandoned_border';
      state.player.roomId = 'room_abandoned_border';
      state.filterChoice = 'BREAK';
      state.legalStatus = 'CITIZEN';
      assertEqual(
        ps.getEntityVisuals(state).border_patrol_01?.isPeacefulTalkable,
        true,
        'border_patrol_01 talkable for CITIZEN in BREAK',
      );
      assertEqual(
        ps.inspectEntity(state, 'border_patrol_01')?.statusLabel,
        'Hòa bình — Tiếp cận để giao tiếp',
        'border_patrol_01 inspect peaceful for CITIZEN',
      );
      state.legalStatus = 'OUTLAW';
      assertEqual(
        ps.getEntityVisuals(state).border_patrol_01?.isPeacefulTalkable,
        false,
        'border_patrol_01 hostile for OUTLAW',
      );
      assertEqual(
        ps.inspectEntity(state, 'border_patrol_01')?.statusLabel,
        'Thù địch',
        'border_patrol_01 inspect hostile for OUTLAW',
      );
      const [patrolTalk] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'border_patrol_01', hasBadge: false }],
        75,
        'BREAK',
      );
      assertEqual(
        patrolTalk.text,
        'Tuần Vệ Tuần Tra Biên Ải: "Khu vực có nhiễu động từ mảnh dị vật. Thu hồi và bàn giao đúng tuyến — đừng cản trở tuần tra."',
        'border_patrol_01 talkDialogue verbatim',
      );

      // 4. ruin_deserter 2-beat Tier 7 dialogues: isRefuseTalk, CONVICT priority, undead_outsider, default, and KEEP/70-UNDECIDED illusion
      const [deserterWarn] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_01', legalStatus: 'CONVICT', raceId: 'undead_outsider', isRefuseTalk: true }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        deserterWarn.text,
        'Kẻ Đào Tẩu Phế Tích: "Nói năng gì nữa?! Mày bước thêm một bước là tao liều chết với mày ngay tại đây!"',
        'Beat 1 refuseTalkDialogue verbatim',
      );

      const [deserterConvict] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_01', legalStatus: 'CONVICT', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        deserterConvict.text,
        'Kẻ Đào Tẩu Phế Tích: "Cũng bị Đế luật đẩy đi khổ sai mà mày còn chịu làm tay sai ra đây dọn đường cho bọn chúng sao?!"',
        'Beat 2 prioritizes CONVICT over undead_outsider',
      );

      const [deserterUndead] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_02', legalStatus: 'CITIZEN', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        deserterUndead.text,
        'Kẻ Đào Tẩu Phế Tích: "Lại thêm một kẻ Bất Tử tới lùng người đi khổ sai sao?! Tao thà bỏ xác ở đây chứ đừng hòng lôi về trạm biên ải!"',
        'Beat 2 uses undead_outsider dialogue for non-CONVICT undead',
      );

      const [deserterDefault] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_02', legalStatus: 'CITIZEN', raceId: 'human' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        deserterDefault.text,
        'Kẻ Đào Tẩu Phế Tích: "Cút khỏi đây! Tao thà chết rục ngoài bãi đá này còn hơn nộp mạng đi khổ sai biên trấn!"',
        'Beat 2 uses default Tier 7 dialogue for human CITIZEN',
      );

      const [deserterKeep] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_01', legalStatus: 'OUTLAW', raceId: 'human' }],
        70,
        'KEEP',
        'human',
      );
      assertEqual(
        deserterKeep.text,
        'Kẻ Săn Xác Điên Loạn: "Máu thịt tươi tới rồi! Đừng hòng cướp mảnh đá của ta!"',
        'KEEP uses illusion dialogue for ruin_deserter',
      );

      const [deserterUndecided70] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_deserter_01', legalStatus: 'OUTLAW', raceId: 'human', isRefuseTalk: true }],
        70,
        'UNDECIDED',
        'human',
      );
      assertEqual(deserterUndecided70.text, deserterKeep.text, '70-UNDECIDED guards ruin_deserter dialogue');

      // 5. tax_penalty_writ & shattered_relic_shard DisplayItems (non-consumable, 0% Thánh Viện leak in KEEP/70-UNDECIDED)
      const [writBreak, shardBreak] = ps.getDisplayInventory(
        ['tax_penalty_writ', 'shattered_relic_shard'],
        75,
        'BREAK',
        'human',
      );
      assertEqual(writBreak.name, 'Trát Chuyển Án Khổ Sai Hộ Số 19', 'tax_penalty_writ BREAK name');
      assertEqual(writBreak.canUse, false, 'tax_penalty_writ non-consumable');
      assert(!writBreak.description.includes('Thích Nghi'), 'non-healing writ omits Thích Nghi');
      assertEqual(shardBreak.name, 'Mảnh Báu Vật Rạn Vỡ', 'shattered_relic_shard BREAK name');
      assertEqual(shardBreak.canUse, false, 'shattered_relic_shard non-consumable');

      const [writKeep, shardKeep] = ps.getDisplayInventory(
        ['tax_penalty_writ', 'shattered_relic_shard'],
        70,
        'KEEP',
        'human',
      );
      assertEqual(writKeep.name, 'Sổ Thu Cống Phẩm', 'tax_penalty_writ KEEP name');
      assertEqual(shardKeep.name, 'Mảnh Đá Tà Khí', 'shattered_relic_shard KEEP name');
      assert(!shardKeep.description.includes('Thánh Viện'), 'KEEP shard description hides Thánh Viện');

      const [shardUndecided70] = ps.getDisplayInventory(['shattered_relic_shard'], 70, 'UNDECIDED', 'human');
      assertEqual(shardUndecided70.name, 'Mảnh Đá Tà Khí', '70-UNDECIDED guards shattered_relic_shard name');
      assert(!shardUndecided70.description.includes('Thánh Viện'), '70-UNDECIDED guards shattered_relic_shard description');
    },
  },
  {
    name: 'Phase 7B v0.5.1: getHubPrompt SUBMIT_RELIC_SHARD (all 8 labels, 0% Thánh Viện leak in KEEP) & RELIC_SHARD_SUBMITTED 2-line logs across all 4 Hub reps',
    run: () => {
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();

      // 1. Verify all 8 SUBMIT_RELIC_SHARD button labels appear FIRST when inventory has shattered_relic_shard
      const checkSubmitLabel = (
        roomId: string,
        npcId: string,
        filterChoice: 'BREAK' | 'KEEP',
        legalStatus: 'CITIZEN' | 'ENVOY' | 'CONVICT' | 'OUTLAW',
        inventory: string[],
        expectedLabel: string,
      ): void => {
        state.currentRoomId = roomId;
        state.player.roomId = roomId;
        state.activeHubNpcId = npcId;
        state.filterChoice = filterChoice;
        state.legalStatus = legalStatus;
        state.inventory = [...inventory];
        const prompt = ps.getHubPrompt(state);
        assert(prompt !== null, `hubPrompt exists for ${npcId}`);
        assertEqual(prompt?.options[0].choice, 'SUBMIT_RELIC_SHARD', `${npcId} puts SUBMIT_RELIC_SHARD first`);
        assertEqual(prompt?.options[0].disabled, false, `${npcId} SUBMIT_RELIC_SHARD enabled`);
        assertEqual(prompt?.options[0].label, expectedLabel, `${npcId} submit label verbatim`);
        if (filterChoice === 'KEEP') {
          assert(!JSON.stringify(prompt).includes('Thánh Viện'), `${npcId} KEEP prompt never leaks Thánh Viện`);
        }
      };

      checkSubmitLabel(
        'room_market_street',
        'dwarf_smith_01',
        'BREAK',
        'ENVOY',
        ['world_relic', 'shattered_relic_shard'],
        'Nộp vật chứng Mảnh Báu Vật — +70 Bạc',
      );
      checkSubmitLabel(
        'room_market_street',
        'dwarf_smith_01',
        'BREAK',
        'CITIZEN',
        ['shattered_relic_shard'],
        'Nộp Mảnh Báu Vật — +60 Bạc',
      );
      checkSubmitLabel(
        'room_penal_outpost',
        'beast_warden_01',
        'BREAK',
        'CONVICT',
        ['shattered_relic_shard'],
        'Nộp Mảnh Dị Vật — Xóa Án Khổ Sai',
      );
      checkSubmitLabel(
        'room_penal_outpost',
        'beast_warden_01',
        'BREAK',
        'ENVOY',
        ['world_relic', 'shattered_relic_shard'],
        'Nộp vật chứng Mảnh Báu Vật — +70 Bạc',
      );
      checkSubmitLabel(
        'room_penal_outpost',
        'beast_warden_01',
        'BREAK',
        'CITIZEN',
        ['shattered_relic_shard'],
        'Nộp Mảnh Dị Vật — +60 Bạc',
      );
      checkSubmitLabel(
        'room_outer_sewer',
        'sewer_broker_01',
        'BREAK',
        'OUTLAW',
        ['shattered_relic_shard'],
        'Bán Mảnh Báu Vật — +70 Bạc',
      );
      checkSubmitLabel(
        'room_outer_sewer',
        'sewer_broker_01',
        'KEEP',
        'OUTLAW',
        ['shattered_relic_shard'],
        'Bán Mảnh Đá Tà Khí — +60 Bạc',
      );
      checkSubmitLabel(
        'room_outer_sewer',
        'sanctum_agent_01',
        'BREAK',
        'OUTLAW',
        ['shattered_relic_shard'],
        'Giao Mảnh Báu Vật — +70 Bạc',
      );
      checkSubmitLabel(
        'room_outer_sewer',
        'sanctum_agent_01',
        'KEEP',
        'OUTLAW',
        ['shattered_relic_shard'],
        'Nộp Mảnh Đá Tà Khí — +60 Bạc',
      );

      // 2. RELIC_SHARD_SUBMITTED 2-line logs reading from entities.json submitShardDialogue across all 4 reps
      const smithLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'dwarf_smith_01', silverReward: 70, remainingSilver: 110, clearedConvictStatus: false, endingId: 'SOVEREIGN_PACT' }],
        75,
        'BREAK',
      );
      assertEqual(smithLogs.length, 2, 'RELIC_SHARD_SUBMITTED emits 2 log lines');
      assertEqual(
        smithLogs[0].text,
        'Thợ Rèn Trưởng Người Lùn: "Đúng thứ kim khí chịu phép tôi cần rồi. Cầm lấy tiền công, lữ khách — đường buôn ngoài kia tạm yên thêm một dạo."',
        'dwarf_smith_01 submitShardDialogue verbatim',
      );
      assertEqual(smithLogs[0].isTalk, true, 'line 1 isTalk');
      assertEqual(smithLogs[1].text, 'Đã bàn giao Mảnh Báu Vật Rạn Vỡ (+70 Bạc).', 'line 2 reward summary');

      const wardenConvictLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'beast_warden_01', silverReward: 0, remainingSilver: 15, clearedConvictStatus: true, endingId: 'AWAKENED' }],
        75,
        'BREAK',
      );
      assertEqual(
        wardenConvictLogs[0].text,
        'Đội Trưởng Biên Ải Thú Nhân: "Đủ hạn ngạch rồi. Ta đã đóng dấu xóa án khổ sai vào sổ bộ — từ giờ ngươi được phép bước qua cổng Phố Giao Thương như công dân hợp pháp."',
        'beast_warden_01 CONVICT submitShardDialogue verbatim',
      );
      assertEqual(
        wardenConvictLogs[1].text,
        'Đã bàn giao Mảnh Báu Vật Rạn Vỡ — xóa Án Khổ Sai, khôi phục quy chế Công dân.',
        'beast_warden_01 CONVICT summary line',
      );

      const wardenCitizenLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'beast_warden_01', silverReward: 60, remainingSilver: 85, clearedConvictStatus: false, endingId: 'AWAKENED' }],
        75,
        'BREAK',
      );
      assertEqual(
        wardenCitizenLogs[0].text,
        'Đội Trưởng Biên Ải Thú Nhân: "Nhanh gọn đấy, lữ khách. Tang vật tôi niêm phong chuyển lên trên — đây là bạc thưởng của đội biên ải."',
        'beast_warden_01 CITIZEN submitShardDialogue verbatim',
      );

      const brokerBreakLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'sewer_broker_01', silverReward: 70, remainingSilver: 90, clearedConvictStatus: false, endingId: 'SUMMONER_BLADE' }],
        75,
        'BREAK',
      );
      assertEqual(
        brokerBreakLogs[0].text,
        'Kẻ Môi Giới Cống Ngầm: "Hàng chuẩn đấy, lữ khách. Bạc tươi giao đủ tại chỗ — cửa hầm này lúc nào cũng mở cho người biết điều."',
        'sewer_broker_01 BREAK submitShardDialogue verbatim',
      );

      const brokerKeepLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'sewer_broker_01', silverReward: 60, remainingSilver: 80, clearedConvictStatus: false, endingId: 'SUMMONER_BLADE' }],
        70,
        'KEEP',
      );
      assertEqual(
        brokerKeepLogs[0].text,
        'Tay Buôn Hầm Ngầm: "Thứ đá lạnh xương này có người cần thu mua gấp. Cầm bạc đi, lữ khách — sống sót thêm ngày nào hay ngày đó."',
        'sewer_broker_01 KEEP submitShardDialogue verbatim',
      );
      assertEqual(brokerKeepLogs[1].text, 'Đã thu hồi Mảnh Đá Tà Khí (+60 Bạc).', 'KEEP summary uses illusion name');

      const sanctumBreakLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'sanctum_agent_01', silverReward: 70, remainingSilver: 90, clearedConvictStatus: false, endingId: 'SUMMONER_BLADE' }],
        75,
        'BREAK',
      );
      assertEqual(
        sanctumBreakLogs[0].text,
        'Phái Viên Ngầm Thánh Viện: "Mảnh Báu Vật đã về tay ta. Cầm lấy bạc — ván cờ đánh sập Nội Thành sắp bước sang hồi tiếp theo rồi, kẻ dị giới."',
        'sanctum_agent_01 BREAK submitShardDialogue verbatim',
      );

      const sanctumKeepLogs = ps.translateEvents(
        [{ type: 'RELIC_SHARD_SUBMITTED', entityId: 'sanctum_agent_01', silverReward: 60, remainingSilver: 80, clearedConvictStatus: false, endingId: 'SUMMONER_BLADE' }],
        70,
        'KEEP',
      );
      assertEqual(
        sanctumKeepLogs[0].text,
        'Liên Lạc Viên Kháng Chiến: "Ngươi đã thu hồi được Mảnh Đá Tà Khí khỏi tay lũ cốt ma. Chúng ta ghi nhận chiến công này — hãy nghỉ ngơi và chuẩn bị cho đợt thanh tẩy kế tiếp."',
        'sanctum_agent_01 KEEP submitShardDialogue verbatim',
      );
      assert(
        !JSON.stringify(sanctumKeepLogs).includes('Thánh Viện') &&
          !JSON.stringify(sanctumKeepLogs).includes('Báu Vật'),
        'sanctum_agent_01 KEEP submission logs never leak Thánh Viện or Báu Vật',
      );
    },
  },
  {
    name: 'Hotfix v0.5.2 (BUG-01): 70-UNDECIDED blocks all [SỰ THẬT] / isTruth leaks on regular items, inspectEntity, and Room 1-3 logs while preserving Rạn vỡ banner',
    run: () => {
      // 1. Preserve Rạn vỡ status label and threshold banner at 70-UNDECIDED
      assertEqual(ps.getVeilStatusLabel(70, 'UNDECIDED'), 'Rạn vỡ', 'BUG-01: keep Rạn vỡ label at 70-UNDECIDED');
      assert(
        ps.getStatusBanner(70, 'UNDECIDED').includes('rạn vỡ'),
        'BUG-01: keep threshold status banner at 70-UNDECIDED',
      );

      // 2. Regular inventory items at 70-UNDECIDED return isTruth: false, isGlitch: true, illusion name/description
      const itemsAt70 = ps.getDisplayInventory(
        ['healing_tonic', 'warm_bread', 'tax_penalty_writ', 'shattered_relic_shard', 'world_relic'],
        70,
        'UNDECIDED',
        'human',
      );
      for (const item of itemsAt70) {
        assertEqual(item.isTruth, false, `BUG-01: ${item.id} must NOT have isTruth: true at 70-UNDECIDED`);
      }
      const tonic70 = itemsAt70.find((i) => i.id === 'healing_tonic')!;
      assertEqual(tonic70.isGlitch, true, 'BUG-01: healing_tonic isGlitch true at 70-UNDECIDED');
      assertEqual(tonic70.name, tonic70.fakeName, 'BUG-01: healing_tonic displays illusion name at 70-UNDECIDED');
      assertEqual(tonic70.description, tonic70.fakeDescription, 'BUG-01: healing_tonic displays illusion desc at 70-UNDECIDED');
      const bread70 = itemsAt70.find((i) => i.id === 'warm_bread')!;
      assertEqual(bread70.isGlitch, true, 'BUG-01: warm_bread isGlitch true at 70-UNDECIDED');
      assertEqual(bread70.name, bread70.fakeName, 'BUG-01: warm_bread displays illusion name at 70-UNDECIDED');

      // 3. inspectEntity at 70-UNDECIDED keeps illusion displayName & glitch metadata for regular entities, zero leak for Hub NPCs
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.lucidity = 70;
      state.filterChoice = 'UNDECIDED';

      const patrolInspect = ps.inspectEntity(state, 'patrol_01')!;
      assertEqual(patrolInspect.displayName, 'Chiến Binh Vong Cốt', 'BUG-01: patrol_01 keeps illusion displayName at 70-UNDECIDED');
      assertEqual(patrolInspect.isGlitching, true, 'BUG-01: patrol_01 isGlitching true at 70-UNDECIDED');
      assertEqual(patrolInspect.glitchTruthName, 'Tuần Vệ Ngoại Vi', 'BUG-01: patrol_01 sets glitchTruthName at 70-UNDECIDED');

      const courierInspect = ps.inspectEntity(state, 'courier_01')!;
      assertEqual(courierInspect.displayName, 'Thây Ma Tải Xác', 'BUG-01: courier_01 keeps illusion displayName at 70-UNDECIDED');
      assertEqual(courierInspect.isGlitching, true, 'BUG-01: courier_01 isGlitching true at 70-UNDECIDED');

      const sanctumInspect = ps.inspectEntity(state, 'sanctum_agent_01')!;
      assertEqual(sanctumInspect.displayName, 'Liên Lạc Viên Kháng Chiến', 'BUG-01: sanctum_agent_01 keeps illusion name at 70-UNDECIDED');
      assertEqual(sanctumInspect.isGlitching, false, 'BUG-01: sanctum_agent_01 does not expose glitchTruthName at 70-UNDECIDED');
      assert(!JSON.stringify(sanctumInspect).includes('Thánh Viện'), 'BUG-01: sanctum_agent_01 zero Thánh Viện leak at 70-UNDECIDED');

      // 4. All Room 1-3 & Room 4 events at 70-UNDECIDED emit isTruth: false & isGlitch: true (never hard [SỰ THẬT])
      const eventsAt70: GameEvent[] = [
        { type: 'ATTACKED', attackerId: 'player', targetId: 'patrol_01', damage: 20, targetRemainingHp: 20 },
        { type: 'ENEMY_ATTACKED', attackerId: 'patrol_01', damage: 10, playerRemainingHp: 90 },
        { type: 'ENTITY_DIED', entityId: 'patrol_01' },
        { type: 'ITEM_DROPPED', itemId: 'healing_tonic', entityId: 'patrol_01', position: { x: 4, y: 3 } },
        { type: 'ITEM_PICKED_UP', itemId: 'healing_tonic' },
        { type: 'ITEM_USED', itemId: 'healing_tonic', healAmount: 30, playerHp: 100 },
        { type: 'DIALOGUE_SPOKEN', entityId: 'courier_01' },
        { type: 'AI_FLED', entityId: 'courier_01', from: { x: 4, y: 3 }, to: { x: 5, y: 3 } },
        { type: 'GUARD_INTERVENED', entityId: 'patrol_02' },
        { type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_depot', position: { x: 1, y: 3 } },
        { type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_inner_court', position: { x: 1, y: 3 }, checkpointResolution: 'BREACHED' },
        { type: 'GATE_LOCKED', roomId: 'room_checkpoint', reason: 'CHECKPOINT_SEALED' },
        { type: 'CHECKPOINT_BREACHED' },
      ];
      const logsAt70 = ps.translateEvents(eventsAt70, 70, 'UNDECIDED', 'human');
      assertEqual(logsAt70.length, eventsAt70.length, 'BUG-01: all 13 events translated at 70-UNDECIDED');
      for (const [idx, entry] of logsAt70.entries()) {
        assertEqual(entry.isTruth, false, `BUG-01: event[${idx}] (${eventsAt70[idx].type}) must NOT emit isTruth: true at 70-UNDECIDED`);
        assertEqual(entry.isGlitch, true, `BUG-01: event[${idx}] (${eventsAt70[idx].type}) emits isGlitch: true at 70-UNDECIDED`);
        assert(
          typeof entry.fakeText === 'string' && entry.fakeText.includes('[KHÔI PHỤC MÀN CHE'),
          `BUG-01: event[${idx}] (${eventsAt70[idx].type}) has [KHÔI PHỤC MÀN CHE] fallback for KEEP`,
        );
      }

      // 5. BREAK still unlocks isTruth: true normally
      const [breakAttack] = ps.translateEvents(
        [{ type: 'ATTACKED', attackerId: 'player', targetId: 'patrol_01', damage: 20, targetRemainingHp: 20 }],
        70,
        'BREAK',
        'human',
      );
      assertEqual(breakAttack.isTruth, true, 'BUG-01: BREAK still sets isTruth: true');
    },
  },
  {
    name: 'Hotfix v0.5.2 (BUG-03): RELIC_SHARD_GLITCHED triggers 2-stage 2.7s glitch animation with split trueText and verbatim fakeText',
    run: () => {
      const [shardGlitch] = ps.translateEvents(
        [{ type: 'RELIC_SHARD_GLITCHED', itemId: 'shattered_relic_shard' }],
        70,
        'KEEP',
      );
      const expectedFlash =
        "[CẢNH BÁO]: Tín hiệu nhiễu từ Mảnh Đá Tà Khí... '...kẻ dị giới chịu thuật che mắt của Thánh Viện...'";
      const expectedSettled =
        "[CẢNH BÁO]: Tín hiệu nhiễu từ Mảnh Đá Tà Khí... '...kẻ dị giới chịu thuật che mắt của Thánh Viện...' [KHÔI PHỤC MÀN CHE]: Vật phẩm tà khí đang gây loạn thị giác — mau đưa về Hầm Trú Ẩn Đội Kháng Chiến!";

      assertEqual(shardGlitch.isGlitch, true, 'BUG-03: isGlitch true');
      assertEqual(shardGlitch.isWarning ?? false, false, 'BUG-03: isWarning must not be true (prevents bypass of glitch branch)');
      assertEqual(shardGlitch.isTruth, false, 'BUG-03: isTruth false');
      assertEqual(shardGlitch.noPrefix, true, 'BUG-03: noPrefix true');
      assertEqual(shardGlitch.trueText, expectedFlash, 'BUG-03: Stage 1 trueText flashes Thánh Viện interference');
      assertEqual(shardGlitch.fakeText, expectedSettled, 'BUG-03: Stage 2 fakeText matches STYLE_GLOSSARY 8.3 verbatim');
      assertEqual(shardGlitch.text, expectedSettled, 'BUG-03: text equals fakeText verbatim');
      assert(shardGlitch.trueText !== shardGlitch.fakeText, 'BUG-03: trueText differs from fakeText for 2-stage transition');
    },
  },
  {
    name: 'Hotfix v0.5.2 (BUG-04): buildDisplayPacket disables KEEP world_relic when full HP in target-free room and enables it otherwise',
    run: () => {
      const engine = new GameEngine('human', 'brawler');
      const state = engine.getState();
      state.filterChoice = 'KEEP';
      state.lucidity = 70;
      state.inventory = ['world_relic'];

      // 1. Hub room + full HP => canUse: false, exact actionLabel
      state.currentRoomId = 'room_outer_sewer';
      state.player.roomId = 'room_outer_sewer';
      state.player.hp = state.player.maxHp;
      const hubFullPacket = ps.buildDisplayPacket(state, []);
      const hubFullRelic = hubFullPacket.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(hubFullRelic.canUse, false, 'BUG-04: KEEP relic disabled in Hub at full HP');
      assertEqual(hubFullRelic.actionLabel, 'Không có mục tiêu · HP đã đầy', 'BUG-04: disabled actionLabel verbatim');

      // 2. Stele-only room_abandoned_border + full HP => canUse: false (border_stele_200 ignored as target)
      state.currentRoomId = 'room_abandoned_border';
      state.player.roomId = 'room_abandoned_border';
      for (const e of state.entities) {
        if (e.roomId === 'room_abandoned_border' && !e.isInteractableObject) {
          e.hp = 0;
        }
      }
      const steleOnlyPacket = ps.buildDisplayPacket(state, []);
      const steleOnlyRelic = steleOnlyPacket.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(steleOnlyRelic.canUse, false, 'BUG-04: KEEP relic disabled in stele-only border at full HP');
      assertEqual(steleOnlyRelic.actionLabel, 'Không có mục tiêu · HP đã đầy', 'BUG-04: stele-only disabled actionLabel');

      // 3. Wounded in Hub => canUse: true
      state.currentRoomId = 'room_outer_sewer';
      state.player.roomId = 'room_outer_sewer';
      state.player.hp = state.player.maxHp - 10;
      const hubWoundedPacket = ps.buildDisplayPacket(state, []);
      const hubWoundedRelic = hubWoundedPacket.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(hubWoundedRelic.canUse, true, 'BUG-04: KEEP relic enabled in Hub when wounded');
      assertEqual(hubWoundedRelic.actionLabel, 'Kích hoạt (35 sát thương & +20 HP · 1 lượt)', 'BUG-04: normal KEEP actionLabel');

      // 4. Full HP in room_outpost with alive patrol_01 => canUse: true
      state.currentRoomId = 'room_outpost';
      state.player.roomId = 'room_outpost';
      state.player.hp = state.player.maxHp;
      const combatFullPacket = ps.buildDisplayPacket(state, []);
      const combatFullRelic = combatFullPacket.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(combatFullRelic.canUse, true, 'BUG-04: KEEP relic enabled at full HP when valid target exists');

      // 5. BREAK in Hub at full HP => canUse: true
      state.filterChoice = 'BREAK';
      state.currentRoomId = 'room_market_street';
      state.player.roomId = 'room_market_street';
      state.player.hp = state.player.maxHp;
      const breakHubPacket = ps.buildDisplayPacket(state, []);
      const breakHubRelic = breakHubPacket.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(breakHubRelic.canUse, true, 'BUG-04: BREAK relic stays enabled in Hub at full HP');
    },
  },
  {
    name: 'Phase 8A v0.6A: room_court_hall & room_outer_ruins names/ambients, Act 2 gate locks, and 0% Truth leak in KEEP & 70-UNDECIDED',
    run: () => {
      // 1. Room names & grid sizes
      assertEqual(ps.getRoomName('room_court_hall', 'truth'), 'Sảnh Pháp Chế Nội Thành', 'room_court_hall truth name');
      assertEqual(ps.getRoomName('room_outer_ruins', 'truth'), 'Tàn Lũy Ngoại Giới', 'room_outer_ruins truth name');
      assertEqual(ps.getRoomName('room_outer_ruins', 'illusion'), 'Tàn Lũy Ngoại Giới', 'room_outer_ruins illusion name');

      // 2. room_court_hall ambient (Section 9.1 verbatim)
      const [courtAmbient] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_court_hall', position: { x: 3, y: 6 } }],
        75,
        'BREAK',
      );
      assertEqual(
        courtAmbient.text,
        'Sảnh đá cao vút không một hạt bụi. Bàn thu thuế đặt ngay cạnh bảng niêm yết Án Sung Quân Vĩnh Viễn, còn cuối sảnh là Chấp Pháp Quan Bất Tử đang lặng lẽ rà từng tập hồ sơ.',
        'room_court_hall ambient verbatim per STYLE_GLOSSARY 9.1',
      );
      assertEqual(courtAmbient.isTruth, true, 'room_court_hall ambient isTruth = true');

      // 3. room_outer_ruins ambient across BREAK (truth), KEEP (illusion), 50-UNDECIDED (glitch), and 70-UNDECIDED (0% Truth leak)
      const [ruinsTruth] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_ruins', position: { x: 1, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        ruinsTruth.text,
        'Tường thành đá xám xây khác hẳn lối bản địa nay đổ sập quá nửa, cánh cửa đại sảnh vẫn còn nguyên dấu chốt gãy từ bên trong. Dọc nền đá vỡ, các mạch cổ ngữ rạn sáng lập lòe làm tầm nhìn khẽ rung.',
        'room_outer_ruins truth ambient verbatim per STYLE_GLOSSARY 9.1',
      );
      assertEqual(ruinsTruth.isTruth, true, 'room_outer_ruins truth ambient isTruth = true');

      const expectedRuinsIllusion =
        'Tòa lũy cổ nứt toác giữa lớp tro tàn, cánh cửa đại sảnh đóng chặt như từng giam giữ một cuộc tàn sát. Những vết khắc kỳ dị dưới nền đá rạn sáng mờ đục, tỏa hơi lạnh buốt xương.';
      const [ruinsKeep] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_ruins', position: { x: 1, y: 4 } }],
        75,
        'KEEP',
      );
      assertEqual(ruinsKeep.text, expectedRuinsIllusion, 'room_outer_ruins KEEP illusion ambient verbatim');
      assertEqual(ruinsKeep.isTruth, false, 'room_outer_ruins KEEP ambient isTruth = false');
      assertEqual(ruinsKeep.isGlitch, false, 'room_outer_ruins KEEP ambient isGlitch = false');

      const [ruinsGlitch] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_ruins', position: { x: 1, y: 4 } }],
        50,
        'UNDECIDED',
      );
      assertEqual(ruinsGlitch.isGlitch, true, 'room_outer_ruins 50-UNDECIDED isGlitch = true');
      assertEqual(
        ruinsGlitch.text,
        `[KHÔI PHỤC MÀN CHE: ${expectedRuinsIllusion}]`,
        'room_outer_ruins glitch ambient verbatim per STYLE_GLOSSARY 9.1',
      );

      const [ruins70Undecided] = ps.translateEvents(
        [{ type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_ruins', position: { x: 1, y: 4 } }],
        70,
        'UNDECIDED',
      );
      assertEqual(ruins70Undecided.isTruth, false, 'room_outer_ruins 70-UNDECIDED must NOT leak Truth');
      assertEqual(ruins70Undecided.text, expectedRuinsIllusion, 'room_outer_ruins 70-UNDECIDED stays on illusion');

      // 4. Act 2 gate locks: COURT_HALL_UNSUMMONED & OUTER_RUINS_LOCKED (BREAK vs KEEP vs 70-UNDECIDED)
      const [courtLock] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_market_street', reason: 'COURT_HALL_UNSUMMONED' }],
        75,
        'BREAK',
      );
      assert(courtLock.text.includes('Sảnh Pháp Chế Nội Thành'), 'COURT_HALL_UNSUMMONED mentions Sảnh Pháp Chế');
      assertEqual(courtLock.isWarning, true, 'COURT_HALL_UNSUMMONED isWarning = true');

      const [ruinsLockBreak] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_abandoned_border', reason: 'OUTER_RUINS_LOCKED' }],
        75,
        'BREAK',
      );
      assert(ruinsLockBreak.text.includes('Mảnh Báu Vật Rạn Vỡ'), 'OUTER_RUINS_LOCKED BREAK mentions Mảnh Báu Vật Rạn Vỡ');

      const [ruinsLockKeep] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_abandoned_border', reason: 'OUTER_RUINS_LOCKED' }],
        75,
        'KEEP',
      );
      assert(ruinsLockKeep.text.startsWith('[HỆ THỐNG]:'), 'OUTER_RUINS_LOCKED KEEP uses [HỆ THỐNG]');
      assert(!ruinsLockKeep.text.includes('Thánh Viện'), 'OUTER_RUINS_LOCKED KEEP has 0% Thánh Viện leak');
      assertEqual(ruinsLockKeep.isSystem, true, 'OUTER_RUINS_LOCKED KEEP isSystem = true');

      const [ruinsLock70] = ps.translateEvents(
        [{ type: 'GATE_LOCKED', roomId: 'room_abandoned_border', reason: 'OUTER_RUINS_LOCKED' }],
        70,
        'UNDECIDED',
      );
      assertEqual(ruinsLock70.isTruth, false, 'OUTER_RUINS_LOCKED 70-UNDECIDED does not leak Truth');
    },
  },
  {
    name: 'Phase 8A v0.6A: court_inquisitor_01 talk priority (ENVOY+undead > ENVOY > undead > CITIZEN), beastkin dialogues (4 NPCs), ruin_sentinel_01 & sanctum_hunter_01 (BREAK/KEEP/rescue/betrayal/fallen/talkable)',
    run: () => {
      // 1. court_inquisitor_01 talk priority (Section 9.2A verbatim)
      const [inqCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'court_inquisitor_01', hasBadge: false, legalStatus: 'CITIZEN', raceId: 'human' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        inqCitizen.text,
        'Chấp Pháp Quan Bất Tử: "Hồ sơ của ngươi đã chuyển về Sảnh Pháp Chế, công dân dị giới. Giữ đúng kỷ luật sổ bộ và giao nộp di vật ngoại giới đúng nơi — Đế luật không hỏi ngươi nghĩ gì trong đầu."',
        'court_inquisitor_01 CITIZEN verbatim',
      );

      const [inqEnvoy] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'court_inquisitor_01', hasBadge: false, legalStatus: 'ENVOY', raceId: 'human' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        inqEnvoy.text,
        'Chấp Pháp Quan Bất Tử: "Hồ sơ của ngươi đã gửi lên Thượng đỉnh, Đặc sứ. Tàn Lũy Ngoại Giới vừa có dấu vết người lạ lẻn vào — ra đó thu hồi bằng chứng rồi mang thẳng về đây."',
        'court_inquisitor_01 ENVOY verbatim',
      );

      const [inqUndeadCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'court_inquisitor_01', hasBadge: false, legalStatus: 'CITIZEN', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        inqUndeadCitizen.text,
        'Chấp Pháp Quan Bất Tử: "Một Bất Tử Giả không qua Nghi Thức Vĩnh Hằng mà vẫn tự bước vào Sảnh Pháp Chế — Thượng đỉnh đặc biệt lưu ý hồ sơ của ngươi. Ra Tàn Lũy Ngoại Giới đi; nơi đó vẫn còn dấu tích đồng loại của ngươi từ bốn trăm năm trước."',
        'court_inquisitor_01 undead_outsider CITIZEN overrides plain CITIZEN (undead > CITIZEN)',
      );

      const [inqEnvoyUndead] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'court_inquisitor_01', hasBadge: false, legalStatus: 'ENVOY', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        inqEnvoyUndead.text,
        'Chấp Pháp Quan Bất Tử: "Hồ sơ của ngươi đã gửi lên Thượng đỉnh, Đặc sứ. Tàn Lũy Ngoại Giới vừa có dấu vết người lạ lẻn vào — ra đó thu hồi bằng chứng rồi mang thẳng về đây. Ngoài ra, tòa lũy kia còn lưu dấu tích của những Bất Tử Giả ngoại giới từ bốn trăm năm trước — Thượng đỉnh cũng muốn nghe tường trình của ngươi về chúng."',
        'court_inquisitor_01 ENVOY + undead_outsider appends envoyUndeadAddon verbatim',
      );

      // 2. beastkin race dialogues across captain_01, magistrate_01, beast_warden_01 (CONVICT & CITIZEN), sanctum_agent_01 (Section 9.3 verbatim)
      const [capBeast] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'captain_01', hasBadge: false, raceId: 'beastkin' }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        capBeast.text,
        'Đội Trưởng Kiểm Soát: "Thú Nhân... nhưng không mang thẻ hộ tịch biên trấn. Dị giới hay bản địa thì hạ tay xuống trước đã — Đế luật xét hành vi, không xét giống loài. Đi theo ta." (Ánh nhìn lạnh ngắt trên gương mặt tái bất động lướt qua đôi tai thú của ngươi rồi thu về đúng mực, như đang lập biên bản.)',
        'captain_01 beastkin dialogue verbatim',
      );

      const [magBeast] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'magistrate_01', hasBadge: false, raceId: 'beastkin', imperialRecord: { guardsKilled: 0, civiliansKilled: 0 } }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        magBeast.text,
        'Phán Quan Pháp Chế: "Ba trạm biên giới không đổ một giọt máu. Một Thú Nhân dị giới vẫn giữ được kỷ luật trước thuật che mắt của Thánh Viện — Đế luật bảo hộ mọi công dân nộp thuế bất kể chủng tộc, hồ sơ của ngươi đủ điều kiện xét duyệt."',
        'magistrate_01 beastkin dialogue verbatim',
      );

      const [wardenBeastConvict] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'beast_warden_01', hasBadge: false, legalStatus: 'CONVICT', raceId: 'beastkin' }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        wardenBeastConvict.text,
        'Đội Trưởng Biên Ải Thú Nhân: "Cùng nòi Thú Nhân mà lại để vấy máu dân lành ngay trước cổng thành sao, phạm nhân? Nghe ta nói đây — cầm khẩu phần ra Biên Trấn dọn mảnh dị vật rồi xóa án đi; ngoài kia đám quý tộc nhân loại cũ chỉ chờ tộc mình sẩy chân thôi."',
        'beast_warden_01 beastkin CONVICT verbatim',
      );

      const [wardenBeastCitizen] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'beast_warden_01', hasBadge: false, legalStatus: 'CITIZEN', raceId: 'beastkin' }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        wardenBeastCitizen.text,
        'Đội Trưởng Biên Ải Thú Nhân: "Hiếm thấy một Thú Nhân không có tên trong sổ biên trấn mà vẫn đứng vững trước Pháp Đình đấy, lữ khách. Có ra phế tích thì cẩn thận đám người của Thánh Viện — với bọn chúng, tộc mình chẳng bao giờ được tính là \'người sống\' đâu."',
        'beast_warden_01 beastkin CITIZEN verbatim',
      );

      const [sanctumBeast] = ps.translateEvents(
        [{ type: 'NPC_TALKED', entityId: 'sanctum_agent_01', hasBadge: false, legalStatus: 'OUTLAW', raceId: 'beastkin' }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        sanctumBeast.text,
        'Phái Viên Ngầm Thánh Viện: "Lại là Thú Nhân... Đúng là trớ trêu khi khe nứt đẩy thứ như ngươi tới đây. Đừng trừng mắt với ta — ta chẳng ưa gì đám bám gót Đế Quốc các ngươi, nhưng mang mảnh Báu Vật về thì bạc vẫn đủ, không thiếu một đồng."',
        'sanctum_agent_01 beastkin verbatim',
      );

      // 3. ruin_sentinel_01 dialogues (BREAK default, undead_outsider, refuseTalkDialogue, KEEP & 70-UNDECIDED 0% leak)
      const [sentDefault] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_sentinel_01', raceId: 'human' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        sentDefault.text,
        'Thủ Vệ Bất Tử Tàn Lũy: "Không phải người trong thành... Đám mặc giáp lạ hay lũ người sống lén lút ngoài kia, bước thêm một bước là chết."',
        'ruin_sentinel_01 BREAK default verbatim',
      );

      const [sentUndead] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_sentinel_01', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        sentUndead.text,
        'Thủ Vệ Bất Tử Tàn Lũy: "Cùng hơi thở ngoại giới... nhưng ngươi không phải người của các chủ thành năm xưa. Kẻ nào nhòm ngó Báu Vật trong đại sảnh này đều phải bỏ mạng tại đây."',
        'ruin_sentinel_01 BREAK undead_outsider verbatim',
      );

      const [sentRefuse] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_sentinel_01', isRefuseTalk: true }],
        75,
        'BREAK',
      );
      assertEqual(
        sentRefuse.text,
        'Thủ Vệ Bất Tử Tàn Lũy: "Lệnh khóa cổng của chủ thành chưa từng được gỡ bỏ. Quay ra ngoài, hoặc nằm lại cùng đám phản bội năm xưa."',
        'ruin_sentinel_01 refuseTalkDialogue verbatim',
      );

      const [sentKeep] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'ruin_sentinel_01', raceId: 'undead_outsider' }],
        75,
        'KEEP',
        'undead_outsider',
      );
      assertEqual(
        sentKeep.text,
        'Cốt Ma Giáp Cổ: "Kẻ sống dám đạp lên tro tàn của đại sảnh cổ! Ta sẽ nghiền xương ngươi chôn cùng lời nguyền này!"',
        'ruin_sentinel_01 KEEP verbatim (0% truth leak)',
      );
      assertEqual(sentKeep.isTruth, false, 'ruin_sentinel_01 KEEP isTruth = false');

      // 4. sanctum_hunter_01 dialogues (BREAK default/beastkin/undead/refuse, KEEP rescue/betrayal/fallen) & peaceful talkability
      const [hunterBreakDefault] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', raceId: 'human' }],
        75,
        'BREAK',
        'human',
      );
      assertEqual(
        hunterBreakDefault.text,
        'Trinh Sát Thánh Viện: "Ánh mắt tỉnh táo... ngươi xé được Màn Che rồi mà còn lần ra tận đây? Đã thấy mặt ta giữa Tàn Lũy này thì đừng mong toàn mạng quay về Nội Thành."',
        'sanctum_hunter_01 BREAK default verbatim',
      );

      const [hunterBreakBeast] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', raceId: 'beastkin' }],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(
        hunterBreakBeast.text,
        'Trinh Sát Thánh Viện: "Một tên Thú Nhân dị giới đã xé Màn Che... Đánh hơi theo ta ra tận đây sao? Chết lại chỗ này đi, đừng hòng về báo tin cho đám Bất Tử!"',
        'sanctum_hunter_01 BREAK beastkin verbatim',
      );

      const [hunterBreakUndead] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', raceId: 'undead_outsider' }],
        75,
        'BREAK',
        'undead_outsider',
      );
      assertEqual(
        hunterBreakUndead.text,
        'Trinh Sát Thánh Viện: "Mặt mũi khô quắt không mang giáp Tuần Vệ... mà vẫn giữ được đầu óc tỉnh táo sao? Thứ xác khô ngoài sổ bộ như ngươi đáng lẽ không nên tồn tại — nằm lại dưới đống đá này đi!"',
        'sanctum_hunter_01 BREAK undead_outsider verbatim',
      );

      const [hunterRefuse] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', isRefuseTalk: true }],
        75,
        'BREAK',
      );
      assertEqual(
        hunterRefuse.text,
        'Trinh Sát Thánh Viện: "Câm miệng. Ngươi đã nhìn thấy mặt ta ở đây rồi — hôm nay chỉ một kẻ bước ra khỏi đại sảnh này thôi."',
        'sanctum_hunter_01 BREAK refuseTalkDialogue verbatim',
      );

      const [hunterKeepRescue] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', isRescueTalk: true }],
        75,
        'KEEP',
      );
      assertEqual(
        hunterKeepRescue.text,
        'Trinh Sát Kháng Chiến: "Người mang Khế Ước — may quá, ngươi tới kịp rồi! Lũ cốt ma cổ chặn kín lối ra mất rồi; cầm gấp phong thư này đưa về Hầm Trú Ẩn đi, chúng ta không để nó rơi vào tay Vương triều Xác chết được!"',
        'sanctum_hunter_01 KEEP rescue talk verbatim',
      );
      assertEqual(hunterKeepRescue.isTalk, true, 'rescue talk has isTalk = true');

      const [hunterKeepBetray] = ps.translateEvents(
        [{ type: 'DIALOGUE_SPOKEN', entityId: 'sanctum_hunter_01', isKeepBetrayal: true }],
        75,
        'KEEP',
      );
      assertEqual(
        hunterKeepBetray.text,
        'Trinh Sát Kháng Chiến: "Dừng tay! Ngươi điên rồi sao?! Lời nguyền trong sảnh làm loạn mắt ngươi rồi — chém thêm nhát nữa là ta không nương tay đâu!"',
        'sanctum_hunter_01 KEEP betrayal verbatim',
      );

      const [hunterFallenKeep] = ps.translateEvents(
        [{ type: 'SANCTUM_HUNTER_FALLEN', position: { x: 5, y: 4 }, droppedItemId: 'noble_patron_letter' }],
        75,
        'KEEP',
      );
      assertEqual(
        hunterFallenKeep.text,
        '[HỆ THỐNG]: Trinh Sát Kháng Chiến đã gục ngã dưới tay Cốt Ma Giáp Cổ — mau thu hồi Mật Tín Đội Kháng Chiến rơi trên nền đá!',
        'SANCTUM_HUNTER_FALLEN KEEP verbatim per STYLE_GLOSSARY 9.2A',
      );
      assertEqual(hunterFallenKeep.isSystem, true, 'SANCTUM_HUNTER_FALLEN KEEP isSystem = true');
      assert(!hunterFallenKeep.text.includes('Thánh Viện'), 'SANCTUM_HUNTER_FALLEN KEEP has 0% Thánh Viện leak');

      const [hunterFallenBreak] = ps.translateEvents(
        [{ type: 'SANCTUM_HUNTER_FALLEN', position: { x: 5, y: 4 }, droppedItemId: 'noble_patron_letter' }],
        75,
        'BREAK',
      );
      assert(hunterFallenBreak.text.includes('Trinh Sát Thánh Viện'), 'SANCTUM_HUNTER_FALLEN BREAK uses truth names');
      assert(hunterFallenBreak.text.includes('Mật Thư Đóng Dấu Gia Huy Cũ'), 'SANCTUM_HUNTER_FALLEN BREAK mentions Mật Thư');

      // Inspect & entityVisuals for sanctum_hunter_01: peaceful in KEEP pre-delivery, hostile in BREAK or post-delivery
      const eng = new GameEngine('human', 'brawler');
      const st = eng.getState();
      st.currentRoomId = 'room_outer_ruins';
      st.player.roomId = 'room_outer_ruins';
      st.filterChoice = 'KEEP';
      const keepInspect = ps.inspectEntity(st, 'sanctum_hunter_01')!;
      assertEqual(keepInspect.displayName, 'Trinh Sát Kháng Chiến', 'KEEP inspect name');
      assertEqual(keepInspect.isPeacefulTalkable, true, 'KEEP pre-delivery sanctum_hunter_01 isPeacefulTalkable');
      assertEqual(keepInspect.statusLabel, 'Hòa bình — Tiếp cận để giao tiếp', 'KEEP peaceful label');

      st.hunterDeliveredLetter = true;
      const postDeliveryInspect = ps.inspectEntity(st, 'sanctum_hunter_01')!;
      assertEqual(postDeliveryInspect.isPeacefulTalkable, false, 'post-delivery hunter is no longer talkable');

      st.hunterDeliveredLetter = false;
      st.filterChoice = 'BREAK';
      const breakInspect = ps.inspectEntity(st, 'sanctum_hunter_01')!;
      assertEqual(breakInspect.displayName, 'Trinh Sát Thánh Viện', 'BREAK inspect name');
      assertEqual(breakInspect.isPeacefulTalkable, false, 'BREAK sanctum_hunter_01 is hostile');
      assertEqual(breakInspect.statusLabel, 'Thù địch', 'BREAK hostile label');
    },
  },
  {
    name: 'Phase 8A v0.6A: Archaeological objects (conscription_warrant & ruin_rune_tablet + runecaster deepRead BREAK/KEEP), noble_patron_letter DisplayItem, and SUBMIT_PATRON_LETTER Hub prompt & 2-line logs (all 5 Hub NPCs)',
    run: () => {
      // 1. conscription_warrant & ruin_rune_tablet OBJECT_INSPECTED + inspectEntity (0% leak in KEEP & 70-UNDECIDED)
      const [warrantTruth] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'conscription_warrant', roomId: 'room_court_hall', position: { x: 5, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        warrantTruth.text,
        'Lệnh Thi Hành Án Sung Quân Số 412: "Biên bản niêm yết trước Pháp Đình: \'Tử tù trọng án số 412 đã chịu án trảm đủ trình tự. Thu hồi thi thể chuyển sang đội Tuần vệ biên trấn bổ sung biên chế.\'"',
        'conscription_warrant truth verbatim',
      );

      const [tabletTruth] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'ruin_rune_tablet', roomId: 'room_outer_ruins', position: { x: 8, y: 7 } }],
        75,
        'BREAK',
      );
      assertEqual(
        tabletTruth.text,
        'Phiến Đá Khắc Cổ Ngữ Ngoại Giới: "Mảnh bia khắc danh sách các chủ thành cũ bằng cổ ngữ ngoại giới, nằm trong đại sảnh vốn bị chốt kín từ bên trong. Nhiều cái tên bị gọt nát bằng chính lưỡi kiếm khắc cổ ngữ, bên dưới hằn vội một dòng: \'Đừng giao Báu Vật cho bất kỳ ai.\'"',
        'ruin_rune_tablet truth verbatim',
      );

      const [tabletKeep] = ps.translateEvents(
        [{ type: 'OBJECT_INSPECTED', entityId: 'ruin_rune_tablet', roomId: 'room_outer_ruins', position: { x: 8, y: 7 } }],
        75,
        'KEEP',
      );
      assertEqual(
        tabletKeep.text,
        'Bản Khắc Nguyền Cổ: "Phiến đá mục nát khắc đầy ký tự kỳ dị không rõ nguồn gốc, ám mùi tro tàn chết chóc. Đại sảnh đổ nát này dường như từng là nơi lũ quái vật cổ đại tàn sát lẫn nhau."',
        'ruin_rune_tablet KEEP illusion verbatim',
      );
      assertEqual(tabletKeep.isTruth, false, 'ruin_rune_tablet KEEP isTruth = false');

      // 2. runecaster RUNE_LORE_DECODED (UNDECIDED +5, BREAK deepRead 2 lines, KEEP 2-stage 2.7s glitch)
      const [decodeUndecided] = ps.translateEvents(
        [{ type: 'RUNE_LORE_DECODED', sourceId: 'world_relic', lucidityGain: 5, deepRead: false }],
        10,
        'UNDECIDED',
      );
      assertEqual(
        decodeUndecided.text,
        '[Giải Mã Cổ Ngữ: Phát hiện dấu khắc cổ bất thường (+5 Độ Tỉnh Táo).]',
        'RUNE_LORE_DECODED UNDECIDED log verbatim per STYLE_GLOSSARY 9.3',
      );
      assertEqual(decodeUndecided.isTruth, false, 'UNDECIDED decode log isTruth = false');

      const decodeBreakDeep = ps.translateEvents(
        [{ type: 'RUNE_LORE_DECODED', sourceId: 'ruin_rune_tablet', lucidityGain: 0, deepRead: true, position: { x: 8, y: 7 } }],
        75,
        'BREAK',
      );
      assertEqual(decodeBreakDeep.length, 2, 'BREAK deepRead emits 2 lines');
      assertEqual(
        decodeBreakDeep[0].text,
        '[Giải Mã Cổ Ngữ: Đọc thông lớp văn tự chìm trên phiến đá.]',
        'BREAK deepRead header verbatim per STYLE_GLOSSARY 9.3',
      );
      assertEqual(
        decodeBreakDeep[1].text,
        "Ngươi đọc ra thêm một dòng khắc chìm dưới lớp tro bụi: 'Cả bốn kẻ đều tin ba kẻ kia đã giấu riêng Báu Vật — khóa cổng trong lại, chết sạch cùng nhau còn hơn.'",
        'BREAK deepRead body verbatim per STYLE_GLOSSARY 9.2A',
      );

      const [decodeKeepDeep] = ps.translateEvents(
        [{ type: 'RUNE_LORE_DECODED', sourceId: 'ruin_rune_tablet', lucidityGain: 0, deepRead: true, position: { x: 8, y: 7 } }],
        75,
        'KEEP',
      );
      assertEqual(decodeKeepDeep.isGlitch, true, 'KEEP deepRead triggers 2-stage glitch');
      assertEqual(decodeKeepDeep.isTruth, false, 'KEEP deepRead isTruth = false');
      assertEqual(decodeKeepDeep.noPrefix, true, 'KEEP deepRead noPrefix = true');
      assertEqual(
        decodeKeepDeep.trueText,
        "[CẢNH BÁO]: Văn tự ngoại giới phản hồi bất thường... '...khóa cổng trong lại, chết sạch cùng nhau...'",
        'KEEP deepRead flash trueText',
      );
      assertEqual(
        decodeKeepDeep.text,
        "[CẢNH BÁO]: Văn tự ngoại giới phản hồi bất thường... '...khóa cổng trong lại, chết sạch cùng nhau...' [KHÔI PHỤC MÀN CHE]: Dấu khắc nguyền cổ đang làm loạn tầm nhìn — lùi khỏi phiến đá ngay!",
        'KEEP deepRead resolved text verbatim per STYLE_GLOSSARY 9.2A',
      );

      // 3. noble_patron_letter DisplayItem (BREAK vs KEEP vs 70-UNDECIDED; 0% glitch in KEEP, 0% truth leak before BREAK)
      const [letterBreak] = ps.getDisplayInventory(['noble_patron_letter'], 75, 'BREAK');
      assertEqual(letterBreak.name, 'Mật Thư Đóng Dấu Gia Huy Cũ', 'noble_patron_letter BREAK name');
      assertEqual(
        letterBreak.description,
        "Thư gửi Hội Đồng Giám Viện từ hậu duệ một dòng quý tộc nhân loại cũ: 'Bạc và dược liệu đã chuyển đủ cho đợt triệu hồi này. Khi Nội Thành thất thủ, nhớ giữ đúng giao ước: hoàn trả đất biên giới và đẩy sạch đám Thú Nhân về lại rừng hoang như trước.'",
        'noble_patron_letter BREAK description verbatim',
      );
      assertEqual(letterBreak.isTruth, true, 'noble_patron_letter BREAK isTruth = true');

      const [letterKeep] = ps.getDisplayInventory(['noble_patron_letter'], 75, 'KEEP');
      assertEqual(letterKeep.name, 'Mật Tín Đội Kháng Chiến', 'noble_patron_letter KEEP name');
      assertEqual(
        letterKeep.description,
        "Bức thư bị mờ nhòe do ẩm mốc, chỉ đọc rõ dòng đầu: 'Đã chuyển đủ bạc và thuốc men hỗ trợ công cuộc giải phóng người sống.' Phần chữ phía dưới bị sương xám che mờ không thể đọc.",
        'noble_patron_letter KEEP description verbatim',
      );
      assertEqual(letterKeep.isGlitch, false, 'noble_patron_letter KEEP has NO glitch (uses grey fog)');
      assertEqual(letterKeep.isTruth, false, 'noble_patron_letter KEEP isTruth = false');

      const [letter70] = ps.getDisplayInventory(['noble_patron_letter'], 70, 'UNDECIDED');
      assertEqual(letter70.isTruth, false, 'noble_patron_letter 70-UNDECIDED blocks Truth leak');
      assertEqual(letter70.name, 'Mật Tín Đội Kháng Chiến', 'noble_patron_letter 70-UNDECIDED keeps illusion name');

      // 4. getHubPrompt for all 5 Hub NPCs with noble_patron_letter
      const eng = new GameEngine('beastkin', 'runecaster');
      const st = eng.getState();
      st.filterChoice = 'BREAK';
      st.legalStatus = 'ENVOY';
      st.inventory = ['world_relic', 'shattered_relic_shard', 'noble_patron_letter'];

      // court_inquisitor_01: ONLY SUBMIT_PATRON_LETTER (+100 ENVOY+relic) + CLOSE_HUB_MENU (no shard, buy, claim, rest!)
      st.currentRoomId = 'room_court_hall';
      st.player.roomId = 'room_court_hall';
      st.activeHubNpcId = 'court_inquisitor_01';
      const inqPromptEnvoy = ps.getHubPrompt(st)!;
      assertEqual(inqPromptEnvoy.options.length, 2, 'court_inquisitor_01 has only SUBMIT_PATRON_LETTER + CLOSE_HUB_MENU');
      assertEqual(inqPromptEnvoy.options[0].choice, 'SUBMIT_PATRON_LETTER', 'first option is SUBMIT_PATRON_LETTER');
      assertEqual(inqPromptEnvoy.options[0].label, 'Nộp mật thư cho Ban Chấp Pháp — +100 Bạc', 'ENVOY + relic label');
      assertEqual(inqPromptEnvoy.options[1].choice, 'CLOSE_HUB_MENU', 'second option is CLOSE_HUB_MENU');

      st.legalStatus = 'CITIZEN';
      const inqPromptCitizen = ps.getHubPrompt(st)!;
      assertEqual(inqPromptCitizen.options[0].label, 'Nộp mật thư cho Ban Chấp Pháp — +85 Bạc', 'CITIZEN label');

      // Without letter: court_inquisitor_01 shows ONLY CLOSE_HUB_MENU
      st.inventory = ['world_relic', 'shattered_relic_shard'];
      const inqPromptNoLetter = ps.getHubPrompt(st)!;
      assertEqual(inqPromptNoLetter.options.length, 1, 'court_inquisitor_01 without letter shows only CLOSE_HUB_MENU');
      assertEqual(inqPromptNoLetter.options[0].choice, 'CLOSE_HUB_MENU', 'only CLOSE_HUB_MENU');

      // dwarf_smith_01: NEVER shows SUBMIT_PATRON_LETTER
      st.inventory = ['noble_patron_letter'];
      st.currentRoomId = 'room_market_street';
      st.player.roomId = 'room_market_street';
      st.activeHubNpcId = 'dwarf_smith_01';
      const smithPrompt = ps.getHubPrompt(st)!;
      assert(
        !smithPrompt.options.some((o) => o.choice === 'SUBMIT_PATRON_LETTER'),
        'dwarf_smith_01 never offers SUBMIT_PATRON_LETTER',
      );

      // beast_warden_01: BREAK offers SUBMIT_PATRON_LETTER first (+85 CITIZEN, +80 CONVICT); KEEP does NOT
      st.currentRoomId = 'room_penal_outpost';
      st.player.roomId = 'room_penal_outpost';
      st.activeHubNpcId = 'beast_warden_01';
      st.legalStatus = 'CITIZEN';
      const wardenPromptCit = ps.getHubPrompt(st)!;
      assertEqual(wardenPromptCit.options[0].choice, 'SUBMIT_PATRON_LETTER', 'beast_warden_01 puts letter first');
      assertEqual(wardenPromptCit.options[0].label, 'Giao mật thư cho Đội Biên Ải — +85 Bạc', 'beast_warden CITIZEN label');
      st.legalStatus = 'CONVICT';
      const wardenPromptConv = ps.getHubPrompt(st)!;
      assertEqual(wardenPromptConv.options[0].label, 'Giao mật thư cho Đội Biên Ải — +80 Bạc', 'beast_warden CONVICT label');

      // sewer_broker_01: BREAK offers +95; KEEP forbids SUBMIT_PATRON_LETTER completely
      st.currentRoomId = 'room_outer_sewer';
      st.player.roomId = 'room_outer_sewer';
      st.activeHubNpcId = 'sewer_broker_01';
      st.legalStatus = 'OUTLAW';
      const brokerBreakPrompt = ps.getHubPrompt(st)!;
      assertEqual(brokerBreakPrompt.options[0].choice, 'SUBMIT_PATRON_LETTER', 'sewer_broker BREAK offers letter first');
      assertEqual(brokerBreakPrompt.options[0].label, 'Bán mật thư quý tộc — +95 Bạc', 'sewer_broker BREAK label');

      st.filterChoice = 'KEEP';
      const brokerKeepPrompt = ps.getHubPrompt(st)!;
      assert(
        !brokerKeepPrompt.options.some((o) => o.choice === 'SUBMIT_PATRON_LETTER'),
        'sewer_broker KEEP forbids SUBMIT_PATRON_LETTER',
      );

      // sanctum_agent_01: KEEP offers Giao Mật Tín Đội Kháng Chiến (+80, 0% Thánh Viện leak); BREAK offers +95
      st.activeHubNpcId = 'sanctum_agent_01';
      const agentKeepPrompt = ps.getHubPrompt(st)!;
      assertEqual(agentKeepPrompt.options[0].choice, 'SUBMIT_PATRON_LETTER', 'sanctum_agent KEEP offers letter first');
      assertEqual(agentKeepPrompt.options[0].label, 'Giao Mật Tín Đội Kháng Chiến — +80 Bạc', 'sanctum_agent KEEP label');
      assert(!JSON.stringify(agentKeepPrompt).includes('Thánh Viện'), 'sanctum_agent KEEP prompt has 0% Thánh Viện leak');

      st.filterChoice = 'BREAK';
      const agentBreakPrompt = ps.getHubPrompt(st)!;
      assertEqual(agentBreakPrompt.options[0].label, 'Giao mật thư cho Thánh Viện — +95 Bạc', 'sanctum_agent BREAK label');

      // 5. PATRON_LETTER_SUBMITTED 2-line logs (including beastkin addons at court_inquisitor_01 & beast_warden_01)
      const inqBeastSubmit = ps.translateEvents(
        [{ type: 'PATRON_LETTER_SUBMITTED', entityId: 'court_inquisitor_01', silverReward: 100, remainingSilver: 140, endingId: 'SOVEREIGN_PACT' }],
        75,
        'BREAK',
        'beastkin',
        'ENVOY',
      );
      assertEqual(inqBeastSubmit.length, 2, 'PATRON_LETTER_SUBMITTED emits 2 lines');
      assert(
        inqBeastSubmit[0].text.includes('Dấu gia huy quý tộc cũ đóng ngay cạnh dấu triện Hội Đồng Giám Viện') &&
          inqBeastSubmit[0].text.includes('Ngươi đã đọc dòng cuối trong mật thư rồi chứ, Thú Nhân dị giới?'),
        'court_inquisitor_01 appends beastkin addon verbatim',
      );
      assertEqual(inqBeastSubmit[1].text, 'Đã bàn giao Mật Thư Đóng Dấu Gia Huy Cũ (+100 Bạc).', 'truth summary line');

      const wardenConvictBeastSubmit = ps.translateEvents(
        [{ type: 'PATRON_LETTER_SUBMITTED', entityId: 'beast_warden_01', silverReward: 80, remainingSilver: 95, endingId: 'AWAKENED' }],
        75,
        'BREAK',
        'beastkin',
        'CONVICT',
      );
      assert(
        wardenConvictBeastSubmit[0].text.includes('Cầm lấy phần thưởng đi, phạm nhân') &&
          wardenConvictBeastSubmit[0].text.includes('Giờ thì ngươi thấy rõ rồi chứ — ngoài vòng bảo hộ của Đế luật, chẳng có chỗ nào yên thân cho tộc mình đâu.'),
        'beast_warden_01 CONVICT appends beastkin convict addon (Ta/ngươi)',
      );

      const wardenCitBeastSubmit = ps.translateEvents(
        [{ type: 'PATRON_LETTER_SUBMITTED', entityId: 'beast_warden_01', silverReward: 85, remainingSilver: 110, endingId: 'AWAKENED' }],
        75,
        'BREAK',
        'beastkin',
        'CITIZEN',
      );
      assert(
        wardenCitBeastSubmit[0].text.includes('Cầm lấy số bạc này, lữ khách') &&
          wardenCitBeastSubmit[0].text.includes('Giờ thì lữ khách thấy rõ rồi chứ — ngoài vòng bảo hộ của Đế luật, chẳng có chỗ nào yên thân cho tộc mình đâu.'),
        'beast_warden_01 CITIZEN appends beastkin citizen addon (Tôi/lữ khách)',
      );

      const agentKeepSubmit = ps.translateEvents(
        [{ type: 'PATRON_LETTER_SUBMITTED', entityId: 'sanctum_agent_01', silverReward: 80, remainingSilver: 160, endingId: 'SUMMONER_BLADE' }],
        75,
        'KEEP',
        'human',
        'OUTLAW',
      );
      assertEqual(
        agentKeepSubmit[0].text,
        'Liên Lạc Viên Kháng Chiến: "Phong thư đã về tay chúng ta an toàn. Cầm chút bạc này mua thêm tiếp tế rồi nghỉ sức đi — chuyến này ngươi giữ sống cả đường dây ngoài biên ải đấy."',
        'sanctum_agent_01 KEEP submitLetterDialogue verbatim',
      );
      assertEqual(agentKeepSubmit[1].text, 'Đã giao Mật Tín Đội Kháng Chiến (+80 Bạc).', 'KEEP summary line');
    },
  },
  {
    name: 'Phase 8A v0.6A: All 3 QA v0.5.1 fixes (Section 9.4: QA-1 ENVOY world_relic warning/label/log, QA-2 RULE_BREAKER non-OUTLAW, QA-3 unified CONVICT exoneration) & ACT2_UNLOCKED all 5 variants',
    run: () => {
      // QA-1: ENVOY world_relic description warning + actionLabel + merged RELIC_ACTIVATED + ENVOY_DEMOTED log
      const [envoyRelic] = ps.getDisplayInventory(['world_relic'], 75, 'BREAK', 'human', {
        legalStatus: 'ENVOY',
      });
      assert(
        envoyRelic.description.endsWith(
          ' Lưu ý Đặc sứ: Dùng Lăng Kính sẽ hủy vật chứng trước Thượng đỉnh và hạ quy chế về Công dân.',
        ),
        'QA-1: ENVOY world_relic appends exact warning sentence',
      );
      assertEqual(
        envoyRelic.actionLabel,
        'Kích hoạt (+5 ATK, +15 Max HP, +30 HP · Mất quy chế Đặc sứ)',
        'QA-1: ENVOY world_relic actionLabel verbatim per STYLE_GLOSSARY 9.4',
      );

      // Control: CITIZEN world_relic does NOT show ENVOY warning
      const [citRelic] = ps.getDisplayInventory(['world_relic'], 75, 'BREAK', 'human', {
        legalStatus: 'CITIZEN',
      });
      assert(!citRelic.description.includes('Lưu ý Đặc sứ'), 'non-ENVOY world_relic omits ENVOY warning');
      assertEqual(
        citRelic.actionLabel,
        'Kích hoạt (+5 ATK, +15 Max HP, hồi 30 HP · 1 lượt)',
        'non-ENVOY world_relic preserves standard BREAK actionLabel',
      );

      // QA-1 log: adjacent RELIC_ACTIVATED (BREAK) + ENVOY_DEMOTED merges to exact Section 9.4 Row 1 verbatim string
      const demotedLogs = ps.translateEvents(
        [
          { type: 'RELIC_ACTIVATED', mode: 'BREAK', healAmount: 30, appliedModifierId: 'relic_clarity' },
          { type: 'ENVOY_DEMOTED', newStatus: 'CITIZEN' },
        ],
        75,
        'BREAK',
      );
      assertEqual(demotedLogs.length, 1, 'RELIC_ACTIVATED + ENVOY_DEMOTED merges cleanly into single log');
      assertEqual(
        demotedLogs[0].text,
        '[Lăng Kính Thực Tại: Kích hoạt Cộng Hưởng Thực Tại (+5 ATK, +15 Max HP, hồi 30 HP)!] Vật chứng nguyên vẹn đã tan vỡ — quy chế Đặc sứ bị tước, hồ sơ hạ về diện Công dân.',
        'QA-1 combined log verbatim per STYLE_GLOSSARY 9.4',
      );

      // QA-2: ACT2_UNLOCKED RULE_BREAKER splits legalStatus !== OUTLAW (9.4 Row 2) vs OUTLAW (8.5)
      const [act2RuleBreakerCitizen] = ps.translateEvents(
        [{ type: 'ACT2_UNLOCKED', submittedNpcId: 'sewer_broker_01', legalStatus: 'CITIZEN', convictCleared: false, endingVariant: 'SUMMONER_BLADE' }],
        75,
        'BREAK',
      );
      assertEqual(
        act2RuleBreakerCitizen.text,
        'Mảnh Báu Vật Rạn Vỡ đổi lấy bạc tươi giữa bóng tối Hầm Cống Ngoại Vi. Mang hồ sơ sạch trên mặt đất nhưng lại lén bán di vật ngoài sổ bộ, ngươi tự đứng ngoài cả Đế luật lẫn Thánh Viện — còn vết nứt hai trăm năm vẫn đang kéo dài về phía Tàn Lũy Ngoại Giới ngoài xa.',
        'QA-2: RULE_BREAKER non-OUTLAW ACT2_UNLOCKED verbatim per STYLE_GLOSSARY 9.4',
      );

      const [act2RuleBreakerOutlaw] = ps.translateEvents(
        [{ type: 'ACT2_UNLOCKED', submittedNpcId: 'sewer_broker_01', legalStatus: 'OUTLAW', convictCleared: false, endingVariant: 'SUMMONER_BLADE' }],
        75,
        'BREAK',
      );
      assertEqual(
        act2RuleBreakerOutlaw.text,
        'Mảnh Báu Vật Rạn Vỡ đổi lấy bạc tươi giữa bóng tối Hầm Cống Ngoại Vi. Chuyến đi qua bãi đá Biên Trấn Bỏ Hoang không chỉ mang lại sinh kế cho kẻ truy nã, mà còn hé lộ vết nứt hai trăm năm kéo dài về phía Tàn Lũy Ngoại Giới ngoài xa.',
        'RULE_BREAKER OUTLAW ACT2_UNLOCKED verbatim per STYLE_GLOSSARY 8.5',
      );

      // QA-3: ACT2_UNLOCKED AWAKENED convictCleared uses unified Section 9.4 Row 3 (no tax_penalty_writ dependency)
      const [act2ConvictCleared] = ps.translateEvents(
        [{ type: 'ACT2_UNLOCKED', submittedNpcId: 'beast_warden_01', legalStatus: 'CITIZEN', convictCleared: true, endingVariant: 'AWAKENED' }],
        75,
        'BREAK',
      );
      assertEqual(
        act2ConvictCleared.text,
        'Đội Trưởng Biên Ải Thú Nhân đóng dấu xóa án khổ sai lên hồ sơ của ngươi ngay khi nhận đủ mảnh dị vật từ phế tích. Xiềng sắt đã tháo và cánh cổng Phố Giao Thương Nội Thành nay mở rộng — nhưng bóng những kẻ đào tẩu cùng đường ngoài bãi đá kia sẽ còn nhắc ngươi nhớ rất lâu về cái giá lạnh băng của Đế luật.',
        'QA-3: unified CONVICT exoneration ACT2_UNLOCKED verbatim per STYLE_GLOSSARY 9.4',
      );

      // Remaining 2 ACT2_UNLOCKED variants (SOVEREIGN_PACT retro-patched & KEEP)
      const [act2Pact] = ps.translateEvents(
        [{ type: 'ACT2_UNLOCKED', submittedNpcId: 'dwarf_smith_01', legalStatus: 'ENVOY', convictCleared: false, endingVariant: 'SOVEREIGN_PACT' }],
        75,
        'BREAK',
      );
      assertEqual(
        act2Pact.text,
        'Mảnh Báu Vật Rạn Vỡ từ chu kỳ hai trăm năm trước được niêm phong làm vật chứng gửi thẳng tới Sảnh Pháp Chế. Với cả Lăng Kính Thực Tại nguyên vẹn lẫn chứng cứ ngoài thực địa trong tay, ngươi đã đủ tư cách bước vào buổi trình diện của Thượng đỉnh Đế Quốc — nơi sự thật về Tàn Lũy Ngoại Giới đang chờ được lật mở.',
        'ACT2_UNLOCKED SOVEREIGN_PACT retro-patched verbatim per STYLE_GLOSSARY 8.5',
      );

      const [act2Keep] = ps.translateEvents(
        [{ type: 'ACT2_UNLOCKED', submittedNpcId: 'sanctum_agent_01', legalStatus: 'OUTLAW', convictCleared: false, endingVariant: 'SUMMONER_BLADE' }],
        75,
        'KEEP',
      );
      assertEqual(act2Keep.isTruth, false, 'ACT2_UNLOCKED KEEP isTruth = false');
      assertEqual(act2Keep.isSystem, true, 'ACT2_UNLOCKED KEEP isSystem = true');
      assert(!act2Keep.text.includes('Thánh Viện'), 'ACT2_UNLOCKED KEEP has 0% Thánh Viện leak');
    },
  },
  {
    name: 'Phase 8A v0.6A: Build 4x4 options (beastkin & runecaster 0% spoiler/DEF/typo), INSPECT_RELIC DisplayItem, predator_instinct & Rune Trap logs, and Glossary Hygiene Audit',
    run: () => {
      // 1. Build 4x4 options
      const opts = ps.getBuildOptions();
      const beastOpt = opts.races.find((r) => r.id === 'beastkin')!;
      assertEqual(beastOpt.systemHeader, '[HỆ THỐNG]: Thú Nhân', 'beastkin systemHeader');
      assertEqual(beastOpt.traitName, 'Bản Năng Săn Đuổi', 'beastkin traitName');
      assertEqual(beastOpt.maxHpBonus, 5, 'beastkin +5 HP');
      assertEqual(beastOpt.attackBonus, 1, 'beastkin +1 ATK');

      const runeOpt = opts.classes.find((c) => c.id === 'runecaster')!;
      assertEqual(runeOpt.name, 'Cổ Ngữ Sư', 'runecaster name');
      assertEqual(runeOpt.traitName, 'Bẫy Cổ Ngữ', 'runecaster traitName');
      assert(runeOpt.traitDescription.includes('(tồn tại 4 lượt'), 'runecaster typo fixed to "tồn tại 4 lượt"');
      assert(!runeOpt.traitDescription.includes('t tồn tại'), 'no "t tồn tại" typo');

      // 2. runecaster world_relic INSPECT_RELIC DisplayItem flag (only UNDECIDED & before decoding)
      const rcEng = new GameEngine('beastkin', 'runecaster');
      const rcPacketBefore = ps.buildDisplayPacket(rcEng.getState(), []);
      const rcRelicBefore = rcPacketBefore.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(rcRelicBefore.canInspectRelic, true, 'runecaster UNDECIDED exposes canInspectRelic');
      assertEqual(rcRelicBefore.inspectActionLabel, 'Khảo sát (+5 Tỉnh táo · 0 lượt)', 'inspectActionLabel verbatim');

      rcEng.handleAction({ type: 'INSPECT_RELIC' });
      const rcPacketAfter = ps.buildDisplayPacket(rcEng.getState(), []);
      const rcRelicAfter = rcPacketAfter.inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(rcRelicAfter.canInspectRelic, undefined, 'canInspectRelic cleared after decoding world_relic');

      const nonRcEng = new GameEngine('beastkin', 'brawler');
      const nonRcRelic = ps.buildDisplayPacket(nonRcEng.getState(), []).inventory.find((i) => i.id === 'world_relic')!;
      assertEqual(nonRcRelic.canInspectRelic, undefined, 'non-runecaster has no canInspectRelic');

      // 3. beastkin predator_instinct & runecaster Rune Trap logs (including stacked combo_strike + predator_instinct & 70-UNDECIDED 0% leak)
      const stackedAttackLogs = ps.translateEvents(
        [
          {
            type: 'ATTACKED',
            attackerId: 'player',
            targetId: 'ruin_sentinel_01',
            damage: 28,
            targetRemainingHp: 20,
            triggeredTraitId: 'combo_strike',
            bonusDamage: 6,
            predatorInstinctBonus: 5,
          },
        ],
        75,
        'BREAK',
        'beastkin',
      );
      assertEqual(stackedAttackLogs.length, 3, 'stacked combo_strike + predator_instinct emits 3 log entries');
      assertEqual(stackedAttackLogs[1].text, '[Liên Hoàn Quyền: +6 sát thương!]', 'combo_strike log preserved');
      assertEqual(stackedAttackLogs[2].text, '[Bản Năng Săn Đuổi: +5 sát thương!]', 'predator_instinct log verbatim');

      const [trapPlaced] = ps.translateEvents(
        [{ type: 'RUNE_TRAP_PLACED', position: { x: 4, y: 4 }, remainingTurns: 4, damage: 14 }],
        10,
        'UNDECIDED',
      );
      assertEqual(trapPlaced.text, '[Bẫy Cổ Ngữ: Khắc cổ ngữ xuống nền đá (4 lượt).]', 'RUNE_TRAP_PLACED verbatim');

      const [trapTrigBreak] = ps.translateEvents(
        [{ type: 'RUNE_TRAP_TRIGGERED', entityId: 'ruin_sentinel_01', damage: 14, targetRemainingHp: 91, position: { x: 4, y: 4 } }],
        75,
        'BREAK',
      );
      assertEqual(
        trapTrigBreak.text,
        '[Bẫy Cổ Ngữ kích hoạt: Gây 14 sát thương lên Thủ Vệ Bất Tử Tàn Lũy!]',
        'RUNE_TRAP_TRIGGERED BREAK verbatim',
      );
      assertEqual(trapTrigBreak.noPrefix, true, 'RUNE_TRAP_TRIGGERED BREAK has noPrefix = true');

      const [trapTrigKeep] = ps.translateEvents(
        [{ type: 'RUNE_TRAP_TRIGGERED', entityId: 'ruin_sentinel_01', damage: 14, targetRemainingHp: 91, position: { x: 4, y: 4 } }],
        75,
        'KEEP',
      );
      assertEqual(
        trapTrigKeep.text,
        '[Bẫy Cổ Ngữ kích hoạt: Gây 14 sát thương lên Cốt Ma Giáp Cổ!]',
        'RUNE_TRAP_TRIGGERED KEEP uses illusion name',
      );
      assertEqual(trapTrigKeep.isTruth, false, 'RUNE_TRAP_TRIGGERED KEEP isTruth = false');

      const [trapTrig70] = ps.translateEvents(
        [{ type: 'RUNE_TRAP_TRIGGERED', entityId: 'ruin_sentinel_01', damage: 14, targetRemainingHp: 91, position: { x: 4, y: 4 } }],
        70,
        'UNDECIDED',
      );
      assertEqual(trapTrig70.isTruth, false, 'RUNE_TRAP_TRIGGERED 70-UNDECIDED blocks [SỰ THẬT] leak');

      const [trapExpired] = ps.translateEvents(
        [{ type: 'RUNE_TRAP_EXPIRED', position: { x: 4, y: 4 } }],
        10,
        'UNDECIDED',
      );
      assertEqual(trapExpired.text, '[Bẫy Cổ Ngữ đã tan biến khỏi nền đá.]', 'RUNE_TRAP_EXPIRED log');

      // 4. Glossary Hygiene Audit across all Phase 8A outputs (0% archaic terms, 0% "ấn" root words, 0% typo)
      const forbiddenPatterns = [
        'Công Đường',
        'Ban Mật Tấu',
        'Mật thư Thượng đỉnh',
        'triệu kiến',
        'bàn tay xương',
        'sau lớp mũ trụ',
        't tồn tại',
        'cổ ấn',
        'văn ấn',
        'dấu ấn',
        'ấn ký',
        'phong ấn',
      ];
      const auditCorpus = JSON.stringify([
        opts,
        ps.getEndingDisplay('SUMMONER_BLADE', 'KEEP'),
        ps.getEndingDisplay('SUMMONER_BLADE', 'BREAK'),
        ps.getEndingDisplay('AWAKENED', 'BREAK'),
        ps.getEndingDisplay('SOVEREIGN_PACT', 'BREAK'),
        ps.translateEvents(
          [
            { type: 'TRIBUNAL_TRANSITIONED', resolution: 'ENVOY', toRoomId: 'room_market_street', to: { x: 1, y: 3 }, silverGranted: 40 },
            { type: 'ACT2_UNLOCKED', submittedNpcId: 'dwarf_smith_01', legalStatus: 'ENVOY', convictCleared: false, endingVariant: 'SOVEREIGN_PACT' },
            { type: 'ACT2_UNLOCKED', submittedNpcId: 'beast_warden_01', legalStatus: 'CITIZEN', convictCleared: true, endingVariant: 'AWAKENED' },
            { type: 'ACT2_UNLOCKED', submittedNpcId: 'sewer_broker_01', legalStatus: 'CITIZEN', convictCleared: false, endingVariant: 'SUMMONER_BLADE' },
            { type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_court_hall', position: { x: 3, y: 6 } },
            { type: 'ROOM_AMBIENT_OBSERVED', roomId: 'room_outer_ruins', position: { x: 1, y: 4 } },
            { type: 'GATE_LOCKED', roomId: 'room_market_street', reason: 'COURT_HALL_UNSUMMONED' },
            { type: 'GATE_LOCKED', roomId: 'room_abandoned_border', reason: 'OUTER_RUINS_LOCKED' },
            { type: 'RUNE_TRAP_PLACED', position: { x: 2, y: 2 }, remainingTurns: 4, damage: 14 },
            { type: 'RUNE_TRAP_EXPIRED', position: { x: 2, y: 2 } },
            { type: 'RUNE_LORE_DECODED', sourceId: 'ruin_rune_tablet', lucidityGain: 0, deepRead: true },
          ],
          75,
          'BREAK',
          'beastkin',
          'ENVOY',
        ),
      ]);
      for (const forbidden of forbiddenPatterns) {
        assert(
          !auditCorpus.includes(forbidden),
          `Phase 8A Glossary Hygiene: must NOT contain forbidden term "${forbidden}"`,
        );
      }
    },
  },
];

for (const test of tests) {
  test.run();
  console.log(`PASS: ${test.name}`);
}

console.log(`\nALL ${tests.length} PERCEPTION SERVICE TEST SUITES PASSED`);
