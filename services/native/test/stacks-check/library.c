// A system library's part, for test/main-stacks.test.mjs: busy until told the time is up (ov-2287).
int in_library(int (*over)(void)) {
  volatile int sum = 0;
  while (!over())
    for (int i = 0; i < 100000; i++) sum += i;
  return sum;
}
