/* The blur left visible beside a window's opaque content, for test_blur_cover.py. */
#include "../bigstyle-gtk4-module/src/bigstyle-gtk4.c"

static GskRenderNode *
box (int x, int y, int width, int height)
{
  return gsk_color_node_new (&(GdkRGBA) { 0, 0, 0, 1 },
                             &GRAPHENE_RECT_INIT (x, y, width, height));
}

/* A 900x700 window with 15 px corners, 25 px inside its shadow, drawn the way
 * GTK does: its glass and its content, each through a rounded clip. */
static void
check (const char *name, cairo_rectangle_int_t opaque, cairo_rectangle_int_t expected)
{
  GskRenderNode *content = box (opaque.x, opaque.y, opaque.width, opaque.height);
  GskRenderNode *glass = gsk_color_node_new (&(GdkRGBA) { 1, 1, 1, 0.5f },
                                             &GRAPHENE_RECT_INIT (0, 0, 900, 700));
  GskRoundedRect outline;
  GskRenderNode *layers[3], *container, *window;
  Cover cover = { .asked = cairo_region_create () };
  cairo_rectangle_int_t extents;
  cairo_region_t *visible;

  gsk_rounded_rect_init_from_rect (&outline, &GRAPHENE_RECT_INIT (0, 0, 900, 700), 15);
  layers[0] = gsk_outset_shadow_node_new (&outline, &(GdkRGBA) { 0, 0, 0, 0.5f }, 0, 0, 0, 25);
  layers[1] = gsk_rounded_clip_node_new (glass, &outline);
  layers[2] = gsk_rounded_clip_node_new (content, &outline);
  container = gsk_container_node_new (layers, 3);
  window = gsk_clip_node_new (container, &GRAPHENE_RECT_INIT (-25, -25, 950, 750));

  blur_add_rounded (cover.asked, 25, 25, 900, 700, 15);
  cover.opaque = opaque_part (window, 25, 25, cover.asked);
  visible = visible_blur (&cover);
  cairo_region_get_extents (visible, &extents);
  if (extents.width != expected.width || extents.height != expected.height
      || (expected.width > 0 && (extents.x != expected.x || extents.y != expected.y)))
    g_error ("%s: %dx%d at %d,%d", name, extents.width, extents.height, extents.x, extents.y);
  cairo_region_destroy (visible);
  cairo_region_destroy (cover.asked);
  gsk_render_node_unref (window);
  gsk_render_node_unref (container);
  for (int i = 0; i < 3; i++)
    gsk_render_node_unref (layers[i]);
  gsk_render_node_unref (glass);
  gsk_render_node_unref (content);
}

int
main (void)
{
  const cairo_rectangle_int_t whole = { 25, 25, 900, 700 }, nothing = { 0 };

  /* What is opaque counts from the window, what stays visible from its shadow. */
  check ("translucent window", nothing, whole);
  check ("opaque window with rounded corners", (cairo_rectangle_int_t) { 0, 0, 900, 700 }, nothing);
  check ("opaque content under a glass header", (cairo_rectangle_int_t) { 0, 46, 900, 654 },
         (cairo_rectangle_int_t) { 25, 25, 900, 46 });
  check ("opaque content beside a glass sidebar", (cairo_rectangle_int_t) { 250, 0, 650, 700 },
         (cairo_rectangle_int_t) { 25, 25, 250, 700 });
  check ("opaque card inside a thin glass margin", (cairo_rectangle_int_t) { 8, 8, 884, 684 }, whole);
  check ("opaque picture inside a glass window", (cairo_rectangle_int_t) { 200, 200, 300, 300 }, whole);
  return 0;
}
