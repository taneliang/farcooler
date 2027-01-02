// Lays a tree of boxes out with the Yoga that React Native ships, for a test that no browser can run: a browser gives a
// `flex: 1` box in a parent with no height of its own its content's height, and Yoga gives it none (ov-2265).
//
// Reads one box a line, parents first: `<depth> [name=value]...`, then prints each box's top in its parent and its height, in the same
// order. `text=<height>` is a text view whose words are that tall: it is given no more than it is measured in, as React
// Native's is (BaseTextInputShadowNode.h's measureContent, ov-2313). The one argument is how many pixels a point has: 1 if not given.

#include <yoga/Yoga.h>

#include <algorithm>
#include <cstdio>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

/// The words' height, kept in the box's context.
static YGSize measured(YGNodeConstRef box, float width, YGMeasureMode, float height, YGMeasureMode mode) {
  const float words = *static_cast<const float*>(YGNodeGetContext(box));
  return {width, mode == YGMeasureModeExactly ? height : mode == YGMeasureModeAtMost ? std::min(words, height) : words};
}

int main(int argc, char** argv) {
  YGConfigRef config = YGConfigNew();
  if (argc > 1) YGConfigSetPointScaleFactor(config, std::stof(argv[1]));
  std::vector<YGNodeRef> all, open;
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream words(line);
    size_t depth;
    words >> depth;
    YGNodeRef box = YGNodeNewWithConfig(config);
    std::string word;
    while (words >> word) {
      const auto at = word.find('=');
      const std::string name = word.substr(0, at), value = word.substr(at + 1);
      if (name == "flexDirection") {
        YGNodeStyleSetFlexDirection(box, value == "row" ? YGFlexDirectionRow : YGFlexDirectionColumn);
        continue;
      }
      if (name == "alignItems") {
        YGNodeStyleSetAlignItems(box, value == "center" ? YGAlignCenter : value == "flex-end" ? YGAlignFlexEnd : YGAlignStretch);
        continue;
      }
      if (name == "justifyContent") {
        YGNodeStyleSetJustifyContent(box, value == "center" ? YGJustifyCenter : YGJustifyFlexStart);
        continue;
      }
      if (name == "position") {
        YGNodeStyleSetPositionType(box, value == "absolute" ? YGPositionTypeAbsolute : YGPositionTypeRelative);
        continue;
      }
      if (name == "overflow") {
        YGNodeStyleSetOverflow(box, value == "hidden" ? YGOverflowHidden : value == "scroll" ? YGOverflowScroll : YGOverflowVisible);
        continue;
      }
      if (name == "width" && value.back() == '%') {
        YGNodeStyleSetWidthPercent(box, std::stof(value));
        continue;
      }
      const float n = std::stof(value);
      if (name == "text") {
        YGNodeSetContext(box, new float(n));
        YGNodeSetMeasureFunc(box, measured);
        continue;
      }
      if (name == "flex") YGNodeStyleSetFlex(box, n);
      else if (name == "flexShrink") YGNodeStyleSetFlexShrink(box, n);
      else if (name == "flexGrow") YGNodeStyleSetFlexGrow(box, n);
      else if (name == "width") YGNodeStyleSetWidth(box, n);
      else if (name == "height") YGNodeStyleSetHeight(box, n);
      else if (name == "maxWidth") YGNodeStyleSetMaxWidth(box, n);
      else if (name == "minHeight") YGNodeStyleSetMinHeight(box, n);
      else if (name == "maxHeight") YGNodeStyleSetMaxHeight(box, n);
      else if (name == "top") YGNodeStyleSetPosition(box, YGEdgeTop, n);
      else if (name == "left") YGNodeStyleSetPosition(box, YGEdgeLeft, n);
      else if (name == "padding") YGNodeStyleSetPadding(box, YGEdgeAll, n);
      else if (name == "paddingVertical") YGNodeStyleSetPadding(box, YGEdgeVertical, n);
      else if (name == "marginBottom") YGNodeStyleSetMargin(box, YGEdgeBottom, n);
      else if (name == "marginVertical") YGNodeStyleSetMargin(box, YGEdgeVertical, n);
      else if (name == "borderWidth") YGNodeStyleSetBorder(box, YGEdgeAll, n);
      else return std::fprintf(stderr, "no such style: %s\n", name.c_str()), 1;
    }
    open.resize(depth);
    if (depth > 0) YGNodeInsertChild(open.back(), box, YGNodeGetChildCount(open.back()));
    open.push_back(box);
    all.push_back(box);
  }
  YGNodeCalculateLayout(all.front(), YGUndefined, YGUndefined, YGDirectionLTR);
  for (YGNodeRef box : all) std::printf("%g %g\n", YGNodeLayoutGetTop(box), YGNodeLayoutGetHeight(box));
}
