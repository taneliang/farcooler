// Lays a tree of boxes out with the Yoga that React Native ships, for a test that no browser can run: a browser gives a
// `flex: 1` box in a parent with no height of its own its content's height, and Yoga gives it none (ov-2265).
//
// Reads one box a line, parents first: `<depth> [name=value]...`, then prints each box's height in the same order.

#include <yoga/Yoga.h>

#include <cstdio>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

int main() {
  std::vector<YGNodeRef> all, open;
  std::string line;
  while (std::getline(std::cin, line)) {
    std::istringstream words(line);
    size_t depth;
    words >> depth;
    YGNodeRef box = YGNodeNew();
    std::string word;
    while (words >> word) {
      const auto at = word.find('=');
      const std::string name = word.substr(0, at), value = word.substr(at + 1);
      if (name == "flexDirection") {
        YGNodeStyleSetFlexDirection(box, value == "row" ? YGFlexDirectionRow : YGFlexDirectionColumn);
        continue;
      }
      if (name == "alignItems") {
        YGNodeStyleSetAlignItems(box, value == "center" ? YGAlignCenter : YGAlignStretch);
        continue;
      }
      const float n = std::stof(value);
      if (name == "flex") YGNodeStyleSetFlex(box, n);
      else if (name == "flexGrow") YGNodeStyleSetFlexGrow(box, n);
      else if (name == "width") YGNodeStyleSetWidth(box, n);
      else if (name == "height") YGNodeStyleSetHeight(box, n);
      else if (name == "minHeight") YGNodeStyleSetMinHeight(box, n);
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
  for (YGNodeRef box : all) std::printf("%g\n", YGNodeLayoutGetHeight(box));
}
