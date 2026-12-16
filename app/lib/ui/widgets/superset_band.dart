// How a superset looks wherever a routine's exercises are listed: each member carries a coloured
// bar down its left edge, and the group's first member a small "Superset A" tag in the same
// colour. Group n (engine/superset_groups.dart) takes the n % 6 pastel of the rack (K.rack), so
// two supersets side by side never look alike.

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../../engine/superset_groups.dart';
import '../../theme/tokens.dart';
import 'common.dart';

/// The (fill, ink) colour pair of superset group [group].
(Color, Color) supersetColors(int group) => rackOf(group);

/// The bar colour of group [group]: the pastel, deepened a little so it reads on the blush.
Color supersetBarColor(int group) {
  final (fill, ink) = supersetColors(group);
  return Color.lerp(fill, ink, 0.22)!;
}

/// [child] with the coloured left bar of superset [group]; just [child] for no group.
class SupersetBar extends StatelessWidget {
  const SupersetBar({super.key, required this.group, required this.child, this.width = 5});
  final int? group;
  final Widget child;
  final double width;

  @override
  Widget build(BuildContext context) {
    final g = group;
    if (g == null) return child;
    return Container(
      key: ValueKey('superset-bar-$g'),
      decoration: BoxDecoration(
        border: Border(left: BorderSide(color: supersetBarColor(g), width: width)),
      ),
      child: child,
    );
  }
}

/// The small "Superset A" tag of [group], in its colour.
class SupersetTag extends StatelessWidget {
  const SupersetTag(this.group, {super.key, this.label});
  final int group;

  /// The superset's own name (sgName) when it has one, shown after the letter.
  final String? label;

  @override
  Widget build(BuildContext context) {
    final name = label?.trim() ?? '';
    final (fill, ink) = supersetColors(group);
    // KChip's look, but a long superset name ellipsizes instead of overflowing a narrow row.
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: glassBox(context, tint: fill, radius: BorderRadius.circular(K.radiusPill)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(LucideIcons.link, size: 13, color: ink),
          const SizedBox(width: 5),
          Flexible(
            child: Text(
              name.isEmpty ? supersetLabel(group) : '${supersetLabel(group)} · $name',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontFamily: K.font, fontSize: 12, fontWeight: FontWeight.w600, color: ink, height: 1.3),
            ),
          ),
        ],
      ),
    );
  }
}
