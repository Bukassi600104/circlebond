CREATE UNIQUE INDEX active_order ON orders(circle_id,user_id) WHERE status<>'cancelled';
CREATE TRIGGER allocate_order AFTER INSERT ON orders WHEN NEW.status='placed'
BEGIN
 UPDATE memberships SET share=NEW.price,interested=1,category_id=NEW.category_id WHERE circle_id=NEW.circle_id AND user_id=NEW.user_id;
 UPDATE circles SET target=(SELECT coalesce(sum(price),0) FROM orders WHERE circle_id=NEW.circle_id AND status<>'cancelled') WHERE id=NEW.circle_id;
END;
